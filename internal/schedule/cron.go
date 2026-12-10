package schedule

import (
	"fmt"
	"strconv"
	"strings"
	"time"
)

type Cron struct {
	minute, hour, dom, month, dow uint64
	anyDom, anyDow                bool
}

var cronFields = [5]struct {
	name     string
	min, max int
}{
	{"minute", 0, 59},
	{"hour", 0, 23},
	{"day of month", 1, 31},
	{"month", 1, 12},
	{"day of week", 0, 7},
}

func ParseCron(expr string) (*Cron, error) {
	parts := strings.Fields(expr)
	if len(parts) != 5 {
		return nil, fmt.Errorf("a cron expression has 5 fields, got %d", len(parts))
	}
	var masks [5]uint64
	for i, part := range parts {
		f := cronFields[i]
		m, err := parseField(part, f.min, f.max)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", f.name, err)
		}
		masks[i] = m
	}
	if masks[4]&(1<<7) != 0 {
		masks[4] |= 1
	}
	return &Cron{
		minute: masks[0], hour: masks[1], dom: masks[2], month: masks[3], dow: masks[4],
		anyDom: parts[2] == "*", anyDow: parts[4] == "*",
	}, nil
}

func parseField(field string, lo, hi int) (uint64, error) {
	var mask uint64
	for item := range strings.SplitSeq(field, ",") {
		rng, stepText, stepped := strings.Cut(item, "/")
		step := 1
		if stepped {
			n, err := strconv.Atoi(stepText)
			if err != nil || n < 1 {
				return 0, fmt.Errorf("%q is not a valid step", stepText)
			}
			step = n
		}
		start, end := lo, hi
		switch {
		case rng == "*":
		case strings.Contains(rng, "-"):
			a, b, _ := strings.Cut(rng, "-")
			var err error
			if start, err = bound(a, lo, hi); err != nil {
				return 0, err
			}
			if end, err = bound(b, lo, hi); err != nil {
				return 0, err
			}
			if start > end {
				return 0, fmt.Errorf("%q runs backwards", rng)
			}
		default:
			n, err := bound(rng, lo, hi)
			if err != nil {
				return 0, err
			}
			start = n
			if !stepped {
				end = n
			}
		}
		for v := start; v <= end; v += step {
			mask |= 1 << v
		}
	}
	return mask, nil
}

func bound(text string, lo, hi int) (int, error) {
	n, err := strconv.Atoi(text)
	if err != nil {
		return 0, fmt.Errorf("%q is not a number", text)
	}
	if n < lo || n > hi {
		return 0, fmt.Errorf("%d is outside %d-%d", n, lo, hi)
	}
	return n, nil
}

func (c *Cron) Next(after time.Time) time.Time {
	t := after.Truncate(time.Minute).Add(time.Minute)
	limit := t.AddDate(5, 0, 0)
	for t.Before(limit) {
		next := t.Add(time.Minute)
		switch {
		case c.month&(1<<int(t.Month())) == 0:
			next = time.Date(t.Year(), t.Month()+1, 1, 0, 0, 0, 0, t.Location())
		case !c.dayMatches(t):
			next = time.Date(t.Year(), t.Month(), t.Day()+1, 0, 0, 0, 0, t.Location())
		case c.hour&(1<<t.Hour()) == 0:
			next = t.Add(time.Duration(60-t.Minute()) * time.Minute)
		case c.minute&(1<<t.Minute()) != 0 && !repeated(t):
			return t
		}
		if next.After(t) {
			t = next
		} else {
			t = t.Add(time.Minute)
		}
	}
	return time.Time{}
}

func repeated(t time.Time) bool {
	_, now := t.Zone()
	_, before := t.Add(-3 * time.Hour).Zone()
	e := t.Add(time.Duration(now-before) * time.Second)
	return before > now && e.Day() == t.Day() && e.Hour() == t.Hour() && e.Minute() == t.Minute()
}

func (c *Cron) dayMatches(t time.Time) bool {
	dom := c.dom&(1<<t.Day()) != 0
	dow := c.dow&(1<<int(t.Weekday())) != 0
	if c.anyDom || c.anyDow {
		return dom && dow
	}
	return dom || dow
}
