package speech

import (
	"archive/tar"
	"bufio"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const (
	engineVersion = "0.6.0"
	engineURL     = "https://github.com/handy-computer/transcribe.cpp/releases/download/v" + engineVersion + "/"
	maxLibrary    = 256 << 20
	vadFile       = "silero-vad-v6.2-F32.gguf"
	magic         = "GGUF"
)

var errStalled = errors.New("the download stopped receiving data")

type File struct {
	URL    string
	SHA256 string
	Size   int64
}

var engines = map[string]File{
	"darwin/arm64": {URL: engineURL + "transcribe-native-0.6.0-macos-arm64-metal.tar.gz", SHA256: "fd0449374270bf29e38669dbb503d9ab646b0ee6f04a6fff208f2e76c41bde2a", Size: 2823711},
	"darwin/amd64": {URL: engineURL + "transcribe-native-0.6.0-macos-x86_64-cpu.tar.gz", SHA256: "0b5382a82b973c6d2bed58a6fb309af0eb863fc3296a220d5f548dc2c7c3967f", Size: 1913238},
	"linux/amd64":  {URL: engineURL + "transcribe-native-0.6.0-linux-x86_64-cpu-vulkan.tar.gz", SHA256: "6c5825c73f98f7413c66450fabb31e9c3213434f9491356aa78e09ea8964da6d", Size: 22614272},
	"linux/arm64":  {URL: engineURL + "transcribe-native-0.6.0-linux-aarch64-cpu-vulkan.tar.gz", SHA256: "22f68478b923c78cb3a9bd2e7a014dc3f978397db81cffc379d47c53299184f4", Size: 18271700},
}

var vad = File{
	URL:    "https://huggingface.co/handy-computer/silero-vad-v6.2-gguf/resolve/a9b2d61c20ae4ddf3644edb34969e8185a485448/" + vadFile,
	SHA256: "0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6",
	Size:   1241056,
}

type Progress func(done, total int64)

var client = &http.Client{Transport: &http.Transport{
	Proxy:                 http.ProxyFromEnvironment,
	DialContext:           (&net.Dialer{Timeout: 10 * time.Second}).DialContext,
	TLSHandshakeTimeout:   10 * time.Second,
	ResponseHeaderTimeout: 30 * time.Second,
	IdleConnTimeout:       90 * time.Second,
}}

func libraryName() string {
	if runtime.GOOS == "darwin" {
		return "libtranscribe.dylib"
	}
	return "libtranscribe.so"
}

func EngineDir(dir string) string {
	return filepath.Join(dir, "engine-"+engineVersion)
}

func EngineInstalled(dir string) bool {
	_, err := os.Stat(EngineDir(dir))
	return err == nil
}

func InstallEngine(ctx context.Context, dir string, progress Progress) error {
	if EngineInstalled(dir) {
		return nil
	}
	build, ok := engines[runtime.GOOS+"/"+runtime.GOARCH]
	if !ok {
		return fmt.Errorf("the speech engine has no build for %s on %s", runtime.GOOS, runtime.GOARCH)
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.MkdirTemp(dir, ".engine-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	archive := filepath.Join(tmp, "engine.tar.gz")
	if err := Download(ctx, build, archive, progress); err != nil {
		return err
	}
	unpacked := filepath.Join(tmp, "engine")
	if err := unpack(archive, unpacked); err != nil {
		return err
	}
	if err := Download(ctx, vad, filepath.Join(unpacked, vadFile), nil); err != nil {
		return err
	}
	return os.Rename(unpacked, EngineDir(dir))
}

func unpack(archive, dir string) error {
	f, err := os.Open(archive)
	if err != nil {
		return err
	}
	defer f.Close()
	gz, err := gzip.NewReader(bufio.NewReader(f))
	if err != nil {
		return err
	}
	if err := os.Mkdir(dir, 0o700); err != nil {
		return err
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	for tr := tar.NewReader(gz); ; {
		h, err := tr.Next()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		if h.Typeflag != tar.TypeReg || strings.Count(h.Name, "/") != 1 {
			continue
		}
		if h.Size > maxLibrary {
			return fmt.Errorf("%s in the engine archive is too large", h.Name)
		}
		out, err := root.OpenFile(path.Base(h.Name), os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0o700)
		if err != nil {
			return err
		}
		_, err = io.Copy(out, tr)
		if closeErr := out.Close(); err == nil {
			err = closeErr
		}
		if err != nil {
			return err
		}
	}
}

func Download(ctx context.Context, file File, to string, progress Progress) error {
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	stalled := time.AfterFunc(time.Minute, func() { cancel(errStalled) })
	defer stalled.Stop()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, file.URL, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "claudex")
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("%s answered %s", req.URL.Host, resp.Status)
	}
	if err := os.MkdirAll(filepath.Dir(to), 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(to), ".download-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()

	total := max(resp.ContentLength, file.Size)
	sum := sha256.New()
	buf := make([]byte, 1<<20)
	var done int64
	for {
		n, readErr := resp.Body.Read(buf)
		if n > 0 {
			stalled.Reset(time.Minute)
			if _, err := tmp.Write(buf[:n]); err != nil {
				return err
			}
			sum.Write(buf[:n])
			done += int64(n)
			if progress != nil {
				progress(done, total)
			}
		}
		if errors.Is(readErr, io.EOF) {
			break
		}
		if readErr != nil {
			if cause := context.Cause(ctx); cause != nil {
				return cause
			}
			return readErr
		}
	}
	if file.SHA256 != "" && hex.EncodeToString(sum.Sum(nil)) != file.SHA256 {
		return errors.New("the download does not match its published checksum")
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), to)
}

func IsModel(name string) bool {
	f, err := os.Open(name)
	if err != nil {
		return false
	}
	defer f.Close()
	head := make([]byte, len(magic))
	_, err = io.ReadFull(f, head)
	return err == nil && string(head) == magic
}
