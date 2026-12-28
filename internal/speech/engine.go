package speech

import (
	"errors"
	"fmt"
	"path/filepath"
	"runtime"
	"unsafe"

	"github.com/ebitengine/purego"
)

const (
	abiRunParams  = 2
	abiVADResult  = 27
	featureVocab  = 7
	roleASR       = 1 << 0
	statusTrunc   = 18
	statusRepeats = 19
)

type runParams struct {
	structSize      uint64
	task            int32
	timestamps      int32
	pnc             int32
	itn             int32
	diarize         int32
	language        *byte
	targetLanguage  *byte
	keepSpecialTags bool
	family          unsafe.Pointer
	specKDrafts     int32
	vocabulary      **byte
	nVocabulary     int32
	prompt          *byte
	prefix          *byte
	transcriptStyle int32
}

type vadResult struct {
	structSize uint64
	nProbs     int32
	firstFrame int64
	nSegments  int32
}

type engine struct {
	statusString  func(status int32) string
	structSize    func(which int32) uintptr
	logSet        func(callback, userdata uintptr)
	initBackends  func(dir string) int32
	modelLoad     func(path string, params uintptr, out *uintptr) int32
	modelRoles    func(model uintptr) uint32
	modelSupports func(model uintptr, feature int32) bool
	sessionInit   func(model, params uintptr, out *uintptr) int32
	runParamsInit func(params *runParams)
	run           func(session uintptr, pcm *float32, n int32, params *runParams) int32
	fullText      func(session uintptr) string
	vadInit       func(model, params uintptr, out *uintptr) int32
	vadFeed       func(session uintptr, pcm *float32, n int32) int32
	vadReset      func(session uintptr)
	vadResultInit func(result *vadResult)
	vadGetResult  func(session uintptr, result *vadResult) int32
	vadProbs      func(session uintptr) *float32
}

func openEngine(dir string) (*engine, error) {
	lib, err := purego.Dlopen(filepath.Join(dir, libraryName()), purego.RTLD_NOW|purego.RTLD_GLOBAL)
	if err != nil {
		return nil, err
	}
	e := &engine{}
	for name, fn := range map[string]any{
		"transcribe_status_string":    &e.statusString,
		"transcribe_abi_struct_size":  &e.structSize,
		"transcribe_log_set":          &e.logSet,
		"transcribe_init_backends":    &e.initBackends,
		"transcribe_model_load_file":  &e.modelLoad,
		"transcribe_model_roles":      &e.modelRoles,
		"transcribe_model_supports":   &e.modelSupports,
		"transcribe_session_init":     &e.sessionInit,
		"transcribe_run_params_init":  &e.runParamsInit,
		"transcribe_run":              &e.run,
		"transcribe_full_text":        &e.fullText,
		"transcribe_vad_session_init": &e.vadInit,
		"transcribe_vad_stream_feed":  &e.vadFeed,
		"transcribe_vad_stream_reset": &e.vadReset,
		"transcribe_vad_result_init":  &e.vadResultInit,
		"transcribe_vad_get_result":   &e.vadGetResult,
		"transcribe_vad_probs":        &e.vadProbs,
	} {
		sym, err := purego.Dlsym(lib, name)
		if err != nil {
			return nil, err
		}
		purego.RegisterFunc(fn, sym)
	}
	if e.structSize(abiRunParams) != unsafe.Sizeof(runParams{}) || e.structSize(abiVADResult) != unsafe.Sizeof(vadResult{}) {
		return nil, errors.New("the speech engine does not match this version of claudex")
	}
	e.logSet(0, 0)
	if err := e.check(e.initBackends(dir)); err != nil {
		return nil, err
	}
	return e, nil
}

func (e *engine) check(status int32) error {
	if status == 0 {
		return nil
	}
	return errors.New(e.statusString(status))
}

func (e *engine) load(path string) (uintptr, error) {
	var model uintptr
	if err := e.check(e.modelLoad(path, 0, &model)); err != nil {
		return 0, fmt.Errorf("loading %s: %w", filepath.Base(path), err)
	}
	return model, nil
}

func (e *engine) transcribe(session uintptr, pcm []float32, vocabulary []string) (string, error) {
	if len(pcm) == 0 {
		return "", nil
	}
	var pin runtime.Pinner
	defer pin.Unpin()
	params := &runParams{}
	e.runParamsInit(params)
	if len(vocabulary) > 0 {
		terms := make([]*byte, len(vocabulary))
		for i, term := range vocabulary {
			terms[i] = &append([]byte(term), 0)[0]
			pin.Pin(terms[i])
		}
		pin.Pin(&terms[0])
		params.vocabulary, params.nVocabulary = &terms[0], int32(len(terms))
	}
	pin.Pin(params)
	status := e.run(session, &pcm[0], int32(len(pcm)), params)
	if status != statusTrunc && status != statusRepeats {
		if err := e.check(status); err != nil {
			return "", err
		}
	}
	return e.fullText(session), nil
}

func (e *engine) speech(session uintptr, pcm []float32) ([]float32, error) {
	if len(pcm) == 0 {
		return nil, nil
	}
	if err := e.check(e.vadFeed(session, &pcm[0], int32(len(pcm)))); err != nil {
		return nil, err
	}
	var result vadResult
	e.vadResultInit(&result)
	if err := e.check(e.vadGetResult(session, &result)); err != nil {
		return nil, err
	}
	probs := e.vadProbs(session)
	if probs == nil || result.nProbs == 0 {
		return nil, nil
	}
	return append([]float32(nil), unsafe.Slice(probs, result.nProbs)...), nil
}
