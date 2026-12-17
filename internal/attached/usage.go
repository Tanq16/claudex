package attached

import (
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"regexp"
	"slices"
	"time"

	"github.com/tanq16/claudex/internal/agy"
)

const (
	usageEvery   = 10 * time.Minute
	usageTimeout = 30 * time.Second
)

var (
	quotaResetAt    = regexp.MustCompile(`quotaResetTimeStamp"?\s*:\s*"?([^\s\]",}]+)`)
	quotaResetDelay = regexp.MustCompile(`quotaResetDelay"?\s*:\s*"?((?:\d+(?:\.\d+)?(?:ns|us|µs|ms|h|m|s))+)`)
)

type LimitWindow struct {
	Utilization float64 `json:"utilization"`
	ResetsAt    int64   `json:"resetsAt,omitzero"`
}

type quotaOut struct {
	ResetsAt int64 `json:"resetsAt,omitzero"`
}

type agyLimits struct {
	Windows   map[string]*LimitWindow `json:"unifiedWindows"`
	Exhausted *quotaOut               `json:"exhausted,omitzero"`
	Error     string                  `json:"error,omitempty"`
}

func BucketWindow(b *agy.Bucket) *LimitWindow {
	if b == nil {
		return nil
	}
	return &LimitWindow{Utilization: 1 - b.Remaining, ResetsAt: unixOrZero(b.ResetAt)}
}

func unixOrZero(t time.Time) int64 {
	if t.IsZero() {
		return 0
	}
	return t.Unix()
}

func (h *Host) readUsage(force bool) {
	h.usageMu.Lock()
	if h.usageReading || (!force && time.Since(h.usageAt) < usageEvery) {
		h.usageMu.Unlock()
		return
	}
	h.usageReading, h.usageAt = true, time.Now()
	h.usageMu.Unlock()
	go func() {
		defer h.recovered("")
		ctx, cancel := context.WithTimeout(context.Background(), usageTimeout)
		defer cancel()
		quotas, err := agy.ReadUsage(ctx)
		h.usageMu.Lock()
		h.usageReading = false
		h.usageMu.Unlock()
		if err != nil {
			h.report(Report{Kind: UsageReadFailed, Err: err})
			h.setLimits(func(cur *agyLimits) *agyLimits {
				next := &agyLimits{Windows: map[string]*LimitWindow{}, Error: err.Error()}
				if cur != nil {
					next.Windows, next.Exhausted = cur.Windows, cur.Exhausted
				}
				return next
			})
			return
		}
		l := &agyLimits{Windows: map[string]*LimitWindow{}}
		if i := slices.IndexFunc(quotas, func(q agy.Quota) bool { return q.Gemini }); i >= 0 {
			if w := BucketWindow(quotas[i].FiveHour); w != nil {
				l.Windows["five_hour"] = w
			}
			if w := BucketWindow(quotas[i].Weekly); w != nil {
				l.Windows["seven_day"] = w
			}
		}
		h.setLimits(func(*agyLimits) *agyLimits { return l })
	}()
}

func (h *Host) quotaExhausted(reset time.Time) {
	h.setLimits(func(cur *agyLimits) *agyLimits {
		next := &agyLimits{Windows: map[string]*LimitWindow{}, Exhausted: &quotaOut{}}
		if cur != nil {
			next.Windows = cur.Windows
		}
		if !reset.IsZero() {
			next.Exhausted.ResetsAt = reset.Unix()
		}
		return next
	})
}

func (h *Host) quotaRecovered() {
	h.usageMu.Lock()
	out := h.limits != nil && h.limits.Exhausted != nil
	h.usageMu.Unlock()
	if out {
		h.setLimits(func(cur *agyLimits) *agyLimits { return &agyLimits{Windows: cur.Windows} })
	}
}

func (h *Host) setLimits(next func(cur *agyLimits) *agyLimits) {
	h.usageMu.Lock()
	h.limits = next(h.limits)
	data := h.limitsLocked()
	h.usageMu.Unlock()
	for _, s := range h.list() {
		if s.acp == nil {
			continue
		}
		s.mu.Lock()
		s.r.snap.Limits = data
		s.changedLocked()
		s.mu.Unlock()
	}
	h.notify()
}

func (h *Host) cachedLimits() jsontext.Value {
	h.usageMu.Lock()
	defer h.usageMu.Unlock()
	return h.limitsLocked()
}

func (h *Host) limitsLocked() jsontext.Value {
	if h.limits == nil {
		return nil
	}
	data, err := json.Marshal(h.limits, json.Deterministic(true))
	if err != nil {
		return nil
	}
	return data
}

func quotaReset(msg string, now time.Time) time.Time {
	if m := quotaResetAt.FindStringSubmatch(msg); m != nil {
		if t, err := time.Parse(time.RFC3339, m[1]); err == nil {
			return t
		}
	}
	if m := quotaResetDelay.FindStringSubmatch(msg); m != nil {
		if d, err := time.ParseDuration(m[1]); err == nil {
			return now.Add(d)
		}
	}
	return time.Time{}
}
