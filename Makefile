.PHONY: help assets verify-assets icons font pdfjs xterm clean build build-for build-all version

APP_NAME := claudex

VERSION ?= dev-build
GOOS ?= $(shell go env GOOS)
GOARCH ?= $(shell go env GOARCH)

TAILWIND_VERSION    := 4.3.5
LUCIDE_VERSION      := 1.77.0
FONTAWESOME_VERSION := 7.3.1
MARKED_VERSION      := 18.2.1
HIGHLIGHTJS_VERSION := 11.12.0
HIGHLIGHTJS_LANGS   := powershell nginx dockerfile http latex
DOMPURIFY_VERSION   := 3.5.0
MERMAID_VERSION     := 12.3.0
PDFJS_VERSION       := 6.5.438
XTERM_VERSION       := 6.0.0
XTERM_ADDONS        := webgl:0.19.0 fit:0.11.0 clipboard:0.2.0 web-links:0.12.0 unicode11:0.9.0
NERDFONT_VERSION    := 3.5.1
FONTTOOLS_VERSION   := 4.69.1
BROTLI_VERSION      := 1.2.1

ICONS := activity alarm-clock alarm-clock-off archive arrow-down arrow-left arrow-right arrow-up arrow-up-right \
  bell bell-ring book-marked book-open book-plus bot braces brain brush-cleaning cable calendar calendar-clock carets-to-axis-horizontal \
  check check-check chevron-down chevron-left chevron-right chevron-up chevrons-down-up chevrons-up-down circle \
  circle-alert circle-check circle-dashed circle-dot circle-help circle-minus circle-stop circle-x clipboard-check clipboard-copy \
  clock cloud-download cloud-off cloud-upload code command copy corner-down-right download ellipsis eraser \
  external-link eye eye-off file file-box file-braces file-code file-cog file-image file-json file-music \
  file-pen-line file-plus file-search file-text file-video-camera file-warning file-x file-x-2 file-x-corner fold-horizontal folder folder-down \
  folder-git-2 folder-lock folder-open folder-plus folder-root folder-search folder-tree folder-x folders gauge \
  git-branch git-commit-horizontal git-merge git-pull-request git-pull-request-closed git-pull-request-draft globe hash history image-off \
  import info key-round layers layout-dashboard lightbulb link-2 list list-checks list-ordered list-todo \
  loader-circle lock log-in log-out maximize-2 message-circle-question message-square message-square-dashed \
  messages-square mic moon move-horizontal move-vertical notebook-pen octagon-alert octagon-x package package-open palette \
  panel-left-close panel-left-open paperclip pause pencil pencil-line pin play plug \
  plus puzzle refresh-cw repeat rocket rotate-ccw rotate-cw scissors scroll-text search \
  search-x server settings settings-2 sheet shield shield-alert shield-check shield-off shield-question shield-x \
  shrink skip-forward sliders-horizontal smartphone sparkles square square-slash square-terminal star sticky-note store \
  swatch-book tags terminal timer-off trash-2 triangle-alert undo-2 \
  upload user-round user-round-plus users-round volume-2 volume-x wand-sparkles workflow wrap-text wrench x \
  zap zoom-in zoom-out
FA_ICONS := brands/claude brands/github

STATIC_DIR := internal/server/static
JS_DIR     := $(STATIC_DIR)/js
CSS_DIR    := $(STATIC_DIR)/css
FONTS_DIR  := $(STATIC_DIR)/fonts
PDFJS_DIR  := $(JS_DIR)/pdfjs
STAMP      := $(STATIC_DIR)/.assets-stamp

TAILWIND_PLATFORM := $(if $(filter Darwin,$(shell uname -s)),macos,linux)-$(if $(filter arm64 aarch64,$(shell uname -m)),arm64,x64)$(if $(wildcard /lib/ld-musl-*),-musl)
TAILWIND     := .tools/tailwindcss-$(TAILWIND_VERSION)-$(TAILWIND_PLATFORM)
TAILWIND_IN  := internal/server/tailwind.css
THEMES       := internal/server/themes.css
TAILWIND_OUT := $(CSS_DIR)/tailwind.css
APP_SOURCES  := $(shell find $(STATIC_DIR) \( -path $(JS_DIR) -o -path $(CSS_DIR) \) -prune -o -type f \( -name '*.html' -o -name '*.js' \) -print 2>/dev/null)

# Google Fonts serves woff2 only to a browser-shaped User-Agent; an unrecognized
# one gets ttf, which is roughly twice the bytes.
UA := Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36
UVX := uv tool run

CYAN := \033[0;36m
GREEN := \033[0;32m
NC := \033[0m

help: ## Show this help
	@echo "$(CYAN)Available targets:$(NC)"
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  $(GREEN)%-20s$(NC) %s\n", $$1, $$2}'

.DEFAULT_GOAL := help

clean: ## Remove built binaries and downloaded assets
	@rm -f $(APP_NAME) $(APP_NAME)-* $(STAMP)
	@rm -rf $(JS_DIR) $(CSS_DIR) $(FONTS_DIR)
	@echo "$(GREEN)Cleaned$(NC)"

assets: $(STAMP) $(TAILWIND_OUT) ## Download pinned frontend assets and compile the stylesheet (never committed)
	@:

# Every pin lives in this file, so bumping one invalidates the stamp and re-downloads.
$(STAMP): $(MAKEFILE_LIST)
	@mkdir -p $(JS_DIR) $(CSS_DIR) $(FONTS_DIR)
	@$(MAKE) --no-print-directory icons
	@curl -sfL "https://cdn.jsdelivr.net/npm/marked@$(MARKED_VERSION)/lib/marked.umd.js" -o "$(JS_DIR)/marked.umd.js"
	@curl -sfL "https://cdn.jsdelivr.net/npm/dompurify@$(DOMPURIFY_VERSION)/dist/purify.min.js" -o "$(JS_DIR)/purify.min.js"
	@curl -sfL "https://cdn.jsdelivr.net/npm/@highlightjs/cdn-assets@$(HIGHLIGHTJS_VERSION)/highlight.min.js" -o "$(JS_DIR)/highlight.min.js"
	@set -e; for l in $(HIGHLIGHTJS_LANGS); do \
	  curl -sfL "https://cdn.jsdelivr.net/npm/@highlightjs/cdn-assets@$(HIGHLIGHTJS_VERSION)/languages/$$l.min.js" >> "$(JS_DIR)/highlight.min.js"; \
	done
	@curl -sfL "https://cdn.jsdelivr.net/npm/mermaid@$(MERMAID_VERSION)/dist/mermaid.min.js" -o "$(JS_DIR)/mermaid.min.js"
	@$(MAKE) --no-print-directory pdfjs
	@$(MAKE) --no-print-directory xterm
	@$(MAKE) --no-print-directory font FAMILY="Inter" SLUG=inter WEIGHTS="400;500;600;700"
	@$(MAKE) --no-print-directory font FAMILY="Google+Sans" SLUG=google-sans WEIGHTS="400;500;700"
	@$(MAKE) --no-print-directory font FAMILY="JetBrains+Mono" SLUG=jetbrains-mono WEIGHTS="400;700"
	@touch $(STAMP)
	@echo "$(GREEN)Assets downloaded$(NC)"

# URLs are repointed locally so no font is fetched at run time, and only the latin
# blocks are kept because `go:embed` compiles every other subset into the binary too.
font:
	@curl -sfL -H "User-Agent: $(UA)" \
	  "https://fonts.googleapis.com/css2?family=$(FAMILY):wght@$(WEIGHTS)&display=swap" \
	  -o "$(CSS_DIR)/$(SLUG).raw"
	@awk -v slug="$(SLUG)" -v css="$(CSS_DIR)/$(SLUG).css" ' \
	  /^\/\* /{keep = ($$0 ~ /^\/\* latin(-ext)? \*\/$$/)} \
	  !keep {next} \
	  match($$0, /https:\/\/fonts\.gstatic\.com\/[^)]*/) { \
	    url = substr($$0, RSTART, RLENGTH); \
	    if (!(url in name)) { name[url] = slug "-" (++n) ".woff2"; print url, name[url] } \
	    $$0 = substr($$0, 1, RSTART - 1) "/static/fonts/" name[url] substr($$0, RSTART + RLENGTH) \
	  } \
	  {print > css}' "$(CSS_DIR)/$(SLUG).raw" \
	  | xargs -P 8 -n 2 sh -c 'curl -sfL "$$1" -o "$(FONTS_DIR)/$$2"' _
	@rm -f "$(CSS_DIR)/$(SLUG).raw"

icons:
	@set -e; out="$(JS_DIR)/icons.js.part"; trap 'rm -f "$$out"' EXIT; \
	printf '/* @license lucide-static %s - ISC */\nconst ICONS = {\n' "$(LUCIDE_VERSION)" > "$$out"; \
	for n in $(ICONS); do \
	  svg="$$(curl -sfL "https://cdn.jsdelivr.net/npm/lucide-static@$(LUCIDE_VERSION)/icons/$$n.svg")" || { echo "icon $$n is not in lucide-static $(LUCIDE_VERSION)"; exit 1; }; \
	  printf "    '%s': '%s',\n" "$$n" "$$(printf '%s' "$$svg" | grep -v '^<!--' | tr -s ' \n' ' ')" >> "$$out"; \
	done; \
	for n in $(FA_ICONS); do \
	  svg="$$(curl -sfL "https://cdn.jsdelivr.net/npm/@fortawesome/fontawesome-free@$(FONTAWESOME_VERSION)/svgs/$$n.svg")" || { echo "icon $$n is not in Font Awesome Free $(FONTAWESOME_VERSION)"; exit 1; }; \
	  printf "    'fa-%s': '%s',\n" "$${n#*/}" "$$(printf '%s' "$$svg" | sed 's/<svg /<svg width="24" height="24" /')" >> "$$out"; \
	done; \
	echo '};' >> "$$out"; \
	mv "$$out" "$(JS_DIR)/icons.js"

$(TAILWIND):
	@mkdir -p .tools
	@curl -sfL "https://github.com/tailwindlabs/tailwindcss/releases/download/v$(TAILWIND_VERSION)/tailwindcss-$(TAILWIND_PLATFORM)" -o "$@.part"
	@chmod +x "$@.part" && mv "$@.part" "$@"

$(TAILWIND_OUT): $(TAILWIND) $(TAILWIND_IN) $(THEMES) $(APP_SOURCES) $(STAMP)
	@$(TAILWIND) -i $(TAILWIND_IN) -o $@ --minify --silent && touch $@

pdfjs:
	@mkdir -p $(PDFJS_DIR)/build $(PDFJS_DIR)/web/images $(PDFJS_DIR)/wasm
	@set -e; for f in build/pdf.min.mjs build/pdf.worker.min.mjs web/pdf_viewer.mjs web/pdf_viewer.css web/images/loading-icon.gif wasm/openjpeg.wasm wasm/jbig2.wasm wasm/qcms_bg.wasm; do \
	  curl -sfL "https://cdn.jsdelivr.net/npm/pdfjs-dist@$(PDFJS_VERSION)/$$f" -o "$(PDFJS_DIR)/$$f"; \
	done

xterm:
	@curl -sfL "https://cdn.jsdelivr.net/npm/@xterm/xterm@$(XTERM_VERSION)/lib/xterm.js" -o "$(JS_DIR)/xterm.js"
	@curl -sfL "https://cdn.jsdelivr.net/npm/@xterm/xterm@$(XTERM_VERSION)/css/xterm.css" -o "$(CSS_DIR)/xterm.css"
	@set -e; for a in $(XTERM_ADDONS); do \
	  curl -sfL "https://cdn.jsdelivr.net/npm/@xterm/addon-$${a%%:*}@$${a##*:}/lib/addon-$${a%%:*}.js" -o "$(JS_DIR)/addon-$${a%%:*}.js"; \
	done
	@set -e; tmp="$$(mktemp -d)"; trap 'rm -rf "$$tmp"' EXIT; \
	curl -sfL -o "$$tmp/symbols.tar.xz" \
	  "https://github.com/ryanoasis/nerd-fonts/releases/download/v$(NERDFONT_VERSION)/NerdFontsSymbolsOnly.tar.xz"; \
	tar -xJf "$$tmp/symbols.tar.xz" -C "$$tmp" SymbolsNerdFontMono-Regular.ttf; \
	$(UVX) -q --from "fonttools[woff]==$(FONTTOOLS_VERSION)" --with "brotli==$(BROTLI_VERSION)" fonttools ttLib.woff2 compress \
	  -o "$(FONTS_DIR)/SymbolsNerdFontMono-Regular.woff2" "$$tmp/SymbolsNerdFontMono-Regular.ttf" >/dev/null 2>&1 \
	  || (echo "symbols font conversion failed, the xterm target needs uv" && exit 1)

verify-assets: ## Fail early if the embedded tree is missing an asset
	@test -s $(TAILWIND_OUT) || (echo "tailwind.css missing, run 'make assets'" && exit 1)
	@test -s $(JS_DIR)/icons.js || (echo "icons.js missing, run 'make assets'" && exit 1)
	@test -s $(CSS_DIR)/inter.css || (echo "inter.css missing, run 'make assets'" && exit 1)
	@test -s $(CSS_DIR)/google-sans.css || (echo "google-sans.css missing, run 'make assets'" && exit 1)
	@test -s $(CSS_DIR)/jetbrains-mono.css || (echo "jetbrains-mono.css missing, run 'make assets'" && exit 1)

build: assets verify-assets ## Build binary for current platform
	@go build -ldflags="-s -w -X 'main.Version=$(VERSION)'" -o $(APP_NAME) .
	@echo "$(GREEN)Built: ./$(APP_NAME)$(NC)"

build-for: verify-assets ## Build binary for specified GOOS/GOARCH
	@CGO_ENABLED=0 GOOS=$(GOOS) GOARCH=$(GOARCH) go build -ldflags="-s -w -X 'main.Version=$(VERSION)'" -o $(APP_NAME)-$(GOOS)-$(GOARCH) .
	@echo "$(GREEN)Built: ./$(APP_NAME)-$(GOOS)-$(GOARCH)$(NC)"

build-all: assets verify-assets ## Build all platform binaries
	@$(MAKE) build-for GOOS=linux GOARCH=amd64
	@$(MAKE) build-for GOOS=linux GOARCH=arm64
	@$(MAKE) build-for GOOS=darwin GOARCH=amd64
	@$(MAKE) build-for GOOS=darwin GOARCH=arm64

version: ## Calculate next version from commit message
	@LATEST_TAG=$$(git tag --sort=-v:refname | head -n1 || echo "0.0.0"); \
	LATEST_TAG=$${LATEST_TAG#v}; \
	MAJOR=$$(echo "$$LATEST_TAG" | cut -d. -f1); \
	MINOR=$$(echo "$$LATEST_TAG" | cut -d. -f2); \
	PATCH=$$(echo "$$LATEST_TAG" | cut -d. -f3); \
	MAJOR=$${MAJOR:-0}; MINOR=$${MINOR:-0}; PATCH=$${PATCH:-0}; \
	COMMIT_MSG="$$(git log -1 --pretty=%B)"; \
	if echo "$$COMMIT_MSG" | grep -q "\[major-release\]"; then \
		MAJOR=$$((MAJOR + 1)); MINOR=0; PATCH=0; \
	elif echo "$$COMMIT_MSG" | grep -q "\[minor-release\]"; then \
		MINOR=$$((MINOR + 1)); PATCH=0; \
	else \
		PATCH=$$((PATCH + 1)); \
	fi; \
	echo "v$${MAJOR}.$${MINOR}.$${PATCH}"
