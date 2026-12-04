package workspace

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"

	"github.com/tanq16/claudex/internal/fsutil"
)

var variableName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

func ValidVariableName(name string) bool { return variableName.MatchString(name) }

func LoadVariables(path string) (map[string]string, error) {
	vars := map[string]string{}
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return vars, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(data, &vars); err != nil {
		return nil, fmt.Errorf("%s is not valid JSON: %w", path, err)
	}
	return vars, nil
}

func SaveVariables(path string, vars map[string]string) error {
	data, err := json.Marshal(vars, jsontext.WithIndent("  "), json.Deterministic(true))
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), configModes.dir); err != nil {
		return err
	}
	return fsutil.WriteFileAtomic(path, append(data, '\n'), configModes.file)
}
