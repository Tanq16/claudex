package workspace

import (
	"regexp"

	"github.com/tanq16/claudex/internal/fsutil"
)

var variableName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

func ValidVariableName(name string) bool { return variableName.MatchString(name) }

func LoadVariables(path string) (map[string]string, error) {
	vars := map[string]string{}
	if err := fsutil.ReadJSON(path, &vars); err != nil {
		return nil, err
	}
	return vars, nil
}

func SaveVariables(path string, vars map[string]string) error {
	return fsutil.WriteJSON(path, vars)
}
