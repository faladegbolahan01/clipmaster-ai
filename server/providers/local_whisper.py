# Offline speech-to-text. pip install -r requirements-local-whisper.txt
import sys, json
from faster_whisper import WhisperModel

model = WhisperModel(sys.argv[2], device="auto", compute_type="int8")
segments, _ = model.transcribe(sys.argv[1], word_timestamps=True, vad_filter=True)
out = {"segments": [], "words": []}
for s in segments:
    out["segments"].append({"text": s.text, "start": s.start, "end": s.end})
    out["words"] += [{"word": w.word, "start": w.start, "end": w.end} for w in (s.words or [])]
print(json.dumps(out))
