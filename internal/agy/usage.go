package agy

import (
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"
)

type Bucket struct {
	Remaining float64
	ResetAt   time.Time
}

type Quota struct {
	Name     string
	Gemini   bool
	FiveHour *Bucket
	Weekly   *Bucket
}

func ReadUsage(ctx context.Context) ([]Quota, error) {
	cmd := exec.CommandContext(ctx, Binary, "usage", "--json")
	cmd.Env = append(os.Environ(), NoAutoUpdate)
	out, err := cmd.Output()
	if err != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return nil, errors.New("agy usage did not answer in time")
		}
		if e, ok := errors.AsType[*exec.ExitError](err); ok && len(e.Stderr) > 0 {
			return nil, fmt.Errorf("%w: %s", err, strings.TrimSpace(string(e.Stderr)))
		}
		return nil, err
	}
	var r struct {
		Status  string `json:"status"`
		Command struct {
			Data struct {
				Groups []struct {
					Name    string `json:"name"`
					Buckets []struct {
						ID        string    `json:"id"`
						Window    string    `json:"window"`
						Remaining float64   `json:"remaining_fraction"`
						Reset     time.Time `json:"reset_time"`
					} `json:"buckets"`
				} `json:"groups"`
			} `json:"data"`
		} `json:"command"`
	}
	if err := json.Unmarshal(out, &r); err != nil {
		return nil, err
	}
	if r.Status != "SUCCESS" {
		return nil, fmt.Errorf("agy usage reported %q", r.Status)
	}
	var quotas []Quota
	for _, g := range r.Command.Data.Groups {
		q := Quota{Name: g.Name}
		for _, b := range g.Buckets {
			bucket := &Bucket{Remaining: b.Remaining}
			if b.Reset.Unix() > 0 {
				bucket.ResetAt = b.Reset
			}
			if strings.HasPrefix(b.ID, "gemini-") {
				q.Gemini = true
			}
			switch b.Window {
			case "5h":
				q.FiveHour = bucket
			case "weekly":
				q.Weekly = bucket
			}
		}
		quotas = append(quotas, q)
	}
	return quotas, nil
}
