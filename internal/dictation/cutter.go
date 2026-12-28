package dictation

import (
	"encoding/binary"
	"time"

	"github.com/tanq16/claudex/internal/speech"
)

const (
	frameBytes   = speech.FrameSize * 2
	speechStarts = 0.5
	speechEnds   = 0.35
	minFrames    = 3
)

var (
	pieceFrames = frames(time.Minute)
	maxFrames   = frames(75 * time.Second)
	pauseFrames = frames(600 * time.Millisecond)
	keepFrames  = frames(300 * time.Millisecond)
	searchBack  = frames(5 * time.Second)
)

func frames(d time.Duration) int {
	return int(d * speech.SampleRate / time.Second / speech.FrameSize)
}

type cutter struct {
	piece  []byte
	quiet  []byte
	pause  int
	spoken int
}

func (c *cutter) add(audio []byte, probs []float32) [][]byte {
	var out [][]byte
	for i, p := range probs {
		frame := audio[i*frameBytes : (i+1)*frameBytes]
		talking := c.spoken > 0 && c.pause == 0
		if p >= speechStarts || (talking && p >= speechEnds) {
			c.piece = append(append(c.piece, c.quiet...), frame...)
			c.quiet = c.quiet[:0]
			c.pause = 0
			c.spoken++
			if c.spoken >= maxFrames {
				out = append(out, c.split())
			}
			continue
		}
		c.pause++
		if c.spoken > 0 && c.pause <= keepFrames {
			c.piece = append(c.piece, frame...)
		} else {
			c.quiet = append(c.quiet, frame...)
			c.quiet = c.quiet[max(0, len(c.quiet)-keepFrames*frameBytes):]
		}
		if c.spoken >= pieceFrames && c.pause >= pauseFrames {
			out = append(out, c.take(len(c.piece)))
			c.spoken = 0
		}
	}
	return out
}

func (c *cutter) split() []byte {
	total := len(c.piece) / frameBytes
	at, lowest := total, -1
	for i := total - searchBack; i < total; i++ {
		if v := loudness(c.piece[i*frameBytes : (i+1)*frameBytes]); lowest < 0 || v < lowest {
			at, lowest = i, v
		}
	}
	c.spoken = total - at
	return c.take(at * frameBytes)
}

func (c *cutter) take(n int) []byte {
	out := c.piece[:n:n]
	c.piece = append([]byte(nil), c.piece[n:]...)
	return out
}

func (c *cutter) flush() []byte {
	if c.spoken < minFrames {
		return nil
	}
	c.spoken = 0
	return c.take(len(c.piece))
}

func loudness(frame []byte) int {
	sum := 0
	for i := 0; i < len(frame); i += 2 {
		v := int(int16(binary.LittleEndian.Uint16(frame[i:])))
		sum += max(v, -v)
	}
	return sum
}
