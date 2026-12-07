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

type Usage struct {
	FiveHour *Bucket
	Weekly   *Bucket
}

func ReadUsage(ctx context.Context) (Usage, error) {
	cmd := exec.CommandContext(ctx, Binary, "usage", "--json")
	cmd.Env = append(os.Environ(), NoAutoUpdate)
	out, err := cmd.Output()
	if err != nil {
		if e, ok := errors.AsType[*exec.ExitError](err); ok && len(e.Stderr) > 0 {
			return Usage{}, fmt.Errorf("%w: %s", err, strings.TrimSpace(string(e.Stderr)))
		}
		return Usage{}, err
	}
	var r struct {
		Status  string `json:"status"`
		Command struct {
			Data struct {
				Groups []struct {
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
		return Usage{}, err
	}
	if r.Status != "SUCCESS" {
		return Usage{}, fmt.Errorf("agy usage reported %q", r.Status)
	}
	var u Usage
	for _, g := range r.Command.Data.Groups {
		for _, b := range g.Buckets {
			if !strings.HasPrefix(b.ID, "gemini-") {
				continue
			}
			bucket := &Bucket{Remaining: b.Remaining}
			if b.Reset.Unix() > 0 {
				bucket.ResetAt = b.Reset
			}
			switch b.Window {
			case "5h":
				u.FiveHour = bucket
			case "weekly":
				u.Weekly = bucket
			}
		}
	}
	return u, nil
}
