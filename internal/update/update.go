package update

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const latestURL = "https://api.github.com/repos/tanq16/claudex/releases/latest"

type Release struct {
	Tag    string
	Asset  string
	URL    string
	Digest string
}

type Client struct {
	http      *http.Client
	userAgent string
}

func New(version string) *Client {
	return &Client{
		http: &http.Client{
			Transport: &http.Transport{
				Proxy:                 http.ProxyFromEnvironment,
				DialContext:           (&net.Dialer{Timeout: 10 * time.Second}).DialContext,
				TLSHandshakeTimeout:   10 * time.Second,
				ResponseHeaderTimeout: 30 * time.Second,
				IdleConnTimeout:       90 * time.Second,
			},
		},
		userAgent: "claudex/" + version,
	}
}

func (c *Client) get(ctx context.Context, url string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", c.userAgent)
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		return nil, fmt.Errorf("GET %s answered %s", url, resp.Status)
	}
	return resp, nil
}

func (c *Client) Latest(ctx context.Context) (Release, error) {
	resp, err := c.get(ctx, latestURL)
	if err != nil {
		return Release{}, err
	}
	defer resp.Body.Close()
	var r struct {
		Tag    string `json:"tag_name"`
		Assets []struct {
			Name   string `json:"name"`
			URL    string `json:"browser_download_url"`
			Digest string `json:"digest"`
		} `json:"assets"`
	}
	if err := json.UnmarshalRead(io.LimitReader(resp.Body, 4<<20), &r); err != nil {
		return Release{}, err
	}
	want := fmt.Sprintf("claudex-%s-%s", runtime.GOOS, runtime.GOARCH)
	for _, a := range r.Assets {
		if a.Name == want {
			return Release{Tag: r.Tag, Asset: a.Name, URL: a.URL, Digest: a.Digest}, nil
		}
	}
	return Release{}, fmt.Errorf("release %s has no %s asset", r.Tag, want)
}

func Executable() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	return filepath.EvalSymlinks(exe)
}

func Writable(exe string) error {
	f, err := os.CreateTemp(filepath.Dir(exe), ".claudex-update-*")
	if err != nil {
		return err
	}
	f.Close()
	return os.Remove(f.Name())
}

func (c *Client) Install(ctx context.Context, rel Release, exe string) error {
	want, ok := strings.CutPrefix(rel.Digest, "sha256:")
	if !ok {
		return fmt.Errorf("the %s asset has no SHA-256 digest", rel.Asset)
	}
	resp, err := c.get(ctx, rel.URL)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	tmp, err := os.CreateTemp(filepath.Dir(exe), ".claudex-update-*")
	if err != nil {
		return err
	}
	done := false
	defer func() {
		if !done {
			tmp.Close()
			os.Remove(tmp.Name())
		}
	}()
	sum := sha256.New()
	if _, err := io.Copy(io.MultiWriter(tmp, sum), resp.Body); err != nil {
		return err
	}
	if got := hex.EncodeToString(sum.Sum(nil)); got != want {
		return errors.New("the download does not match the release digest")
	}
	if err := tmp.Chmod(0o755); err != nil {
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp.Name(), exe); err != nil {
		return err
	}
	done = true
	return nil
}
