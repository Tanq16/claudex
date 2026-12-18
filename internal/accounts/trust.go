package accounts

import (
	"path/filepath"

	"github.com/tanq16/claudex/internal/fsutil"
)

func ClaudeJSON(dir, defaultDir string) string {
	if filepath.Clean(dir) == filepath.Clean(defaultDir) {
		return filepath.Clean(dir) + ".json"
	}
	return filepath.Join(dir, ".claude.json")
}

func Email(dir, defaultDir string) string {
	var doc struct {
		OAuthAccount struct {
			EmailAddress string `json:"emailAddress"`
		} `json:"oauthAccount"`
	}
	if err := fsutil.ReadJSON(ClaudeJSON(dir, defaultDir), &doc); err != nil {
		return ""
	}
	return doc.OAuthAccount.EmailAddress
}
