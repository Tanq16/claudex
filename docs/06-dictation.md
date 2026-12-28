# Dictation

Dictation turns speech into text in a project's message box. Transcription runs on the machine running ClaudeX, so the audio goes to no outside service. The text is then cleaned up by the project's own agent.

## Setting it up

Dictation is off until you turn it on in the header of Settings > Dictation, which applies to every browser at once. It needs a page served over HTTPS or from localhost, because browsers block the microphone elsewhere.

Download on that tab then fetches the speech engine, transcribe.cpp `v0.6.0`, and the model you picked into `~/.config/claudex/speech/`. The engine has builds for macOS and for Linux on x86_64 and arm64.

| Model | Size | Choose it for |
|---|---|---|
| Parakeet Ultra | 740 MB | speed, in English and 24 other European languages |
| Qwen3-ASR 1.7B | 2.2 GB | fewer mistakes on some speech, but slower |
| Whisper Large v3 Turbo | 886 MB | the widest choice of languages |

- **Before a model is ready**, the mic opens this tab.
- **Switching:** picking a downloaded model switches to it, and a new download is used once it is ready.
- **Other models:** Add model takes a Hugging Face link to any GGUF file transcribe.cpp supports. Adding the same file at another revision replaces that model, which cannot be used until the new download finishes.
- **Turning it off** hides the mic and the shortcut. The models, the dictionary, and the history stay.

## Recording

The mic beside Send, or ⌥+/ (Alt+/), starts a recording, and the same again stops it.

- **Where it works:** the project's session has to be running, with no repeating task holding the composer.
- **Pauses** do not end a recording. It stops by itself at 2 hours.
- **Landing:** the text lands at the cursor in the project where the recording started, even if you switched projects. It is never sent by itself, and undo takes it back out.
- **One at a time:** a second dictation, from any tab or device, is refused while one runs.
- **Dropped connection:** the browser keeps the audio and sends it again when the connection returns within a minute. If a dictation fails, Try again sends the same audio once more.

## What happens to the audio

```
under 15 seconds     recording -> speech model -> message box
15 seconds or more   recording -> pieces of about a minute -> speech model -> cleanup -> message box
```

- **Short recordings:** one under 15 seconds skips cleanup, so the model's own text lands almost at once. It can still hold an "um" or a correction.
- **Longer recordings** are cut at the first pause after a minute of speech. Someone who never pauses is cut by 75 seconds.
- **The wait:** each piece is transcribed and cleaned up while you keep talking, so only the last piece is left when you stop. A long recording can therefore finish faster than a one-minute one.
- **Memory:** the speech model is unloaded after 10 idle minutes, so the next recording takes a little longer to start.

## Cleanup

Sonnet cleans up for a Claude project and Helium for an Antigravity one, both on low thinking and billed to the project's account. It fixes misheard words and punctuation, and removes filler and repeats. It never answers the text or acts on it.

- **Corrections:** when you say "make it red, no wait, blue", cleanup should keep only the blue. It works on one piece at a time, so a correction that lands in the next piece usually leaves both versions in.
- **Names:** cleanup knows only the names in your dictionary, and does not read the project. Add a file or product name it keeps getting wrong.
- **Failed cleanup:** a piece keeps its raw text when cleanup fails or takes over 45 seconds. The same goes for a result much shorter or longer than what was said. After two failures in a row, the remaining pieces stay raw. The bar above the message box says how many pieces were not cleaned up.
- **Raw transcript**, on the same bar, shows what the speech model heard.
- **Transcripts:** Claude cleanups are not saved as conversations. Antigravity keeps each one as a conversation of the folder `~/.config/claudex/speech/cleanup/`.

## Dictionary

One list serves every project. The speech model gets the words, if it accepts a dictionary, and the tab says when it does not. Cleanup gets the words and their notes.

- **Notes** say how a word is misheard or what it means, such as `often heard as "cube control"`.
- **From the message box:** selecting up to four words offers Add to dictionary, which also fixes the selection.
- **Import from Wispr Flow** reads the dictionary in Wispr Flow's database on a Mac.

## History

Settings > Dictation lists past dictations from every project, newest first, with their word count, length, and a copy button. New ones appear while the tab is open.

- **Storage:** each month is one JSON file in `~/.config/claudex/dictations/`, such as `2026-12.json`. An entry holds an ID, the date, the length, the text, and what the speech model heard when cleanup changed it.
- **What shows:** the latest two files. Older ones stay on disk, and ClaudeX never deletes them.
- **Totals:** the count, words, talk time, and average pace cover every month on disk, not only the two shown.
- **Not saved:** audio, and any dictation that was cancelled, failed, or had no speech.
