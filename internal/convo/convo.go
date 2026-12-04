package convo

import (
	"path/filepath"
	"strings"
)

func EncodeProjectPath(absPath string) string {
	return strings.Map(func(r rune) rune {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') {
			return r
		}
		return '-'
	}, absPath)
}

func ProjectDir(configDir, projectPath string) string {
	return filepath.Join(configDir, "projects", EncodeProjectPath(projectPath))
}
