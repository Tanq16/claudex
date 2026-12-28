package dictation

import (
	"context"
	"encoding/json/v2"
	"os"
	"os/exec"
	"path/filepath"
)

const wisprQuery = "select phrase, coalesce(replacement, '') as replacement from Dictionary where isDeleted = 0 and isSnippet = 0"

func wisprFile(home string) string {
	return filepath.Join(home, "Library", "Application Support", "Wispr Flow", "flow.sqlite")
}

func HasWispr(home string) bool {
	_, err := os.Stat(wisprFile(home))
	return err == nil
}

func WisprWords(ctx context.Context, home string) ([]Word, error) {
	out, err := exec.CommandContext(ctx, "sqlite3", "-readonly", "-json", wisprFile(home), wisprQuery).Output()
	if err != nil || len(out) == 0 {
		return nil, err
	}
	var rows []struct {
		Phrase      string `json:"phrase"`
		Replacement string `json:"replacement"`
	}
	if err := json.Unmarshal(out, &rows); err != nil {
		return nil, err
	}
	words := make([]Word, len(rows))
	for i, row := range rows {
		words[i] = Word{Word: row.Phrase}
		if row.Replacement != "" {
			words[i] = Word{Word: row.Replacement, Note: heardAs(row.Phrase)}
		}
	}
	return words, nil
}

func heardAs(phrase string) string {
	return `often heard as "` + phrase + `"`
}
