# /// script
# requires-python = ">=3.11"
# dependencies = [
#   "transformers[torch] @ https://github.com/huggingface/transformers/archive/39bae62e69e3d9414f6bbe397c6c7feddd8efeb7.tar.gz",
#   "accelerate",
#   "torchaudio",
#   "numpy",
# ]
# ///
"""Transcribe ffmpeg's 16 kHz mono PCM WAV to JSON word timings in seconds."""
import argparse
import json
import sys
import wave
from pathlib import Path

import numpy as np
import torch
from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("audio", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--language", default="auto")
    parser.add_argument("--model", required=True)
    parser.add_argument("--revision")
    args = parser.parse_args()
    language = None if args.language == "auto" else args.language

    with wave.open(str(args.audio), "rb") as wav:
        if (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (16000, 1, 2):
            parser.error("expected a 16 kHz mono 16-bit PCM WAV")
        samples = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(np.float32) / 32768

    device = "mps" if torch.backends.mps.is_available() else "cpu"
    dtype = torch.float16 if device == "mps" else torch.float32
    processor = AutoProcessor.from_pretrained(args.model, revision=args.revision)
    model = AutoModelForSpeechSeq2Seq.from_pretrained(args.model, revision=args.revision, dtype=dtype).to(device)
    print("cohere: transcribing", file=sys.stderr, flush=True)
    inputs = processor.apply_transcription_request(samples, language=language).to(device, dtype=model.dtype)
    with torch.inference_mode():
        output = model.generate(**inputs, return_alignment_logits=True)

    # The processor uses audio_chunk_index to restore times on the original audio clock.
    texts = processor.decode(output.sequences, skip_special_tokens=True)
    words = []
    if any(text.strip() for text in texts):
        aligned = processor.align_word_timestamps(
            texts,
            output.alignment_logits,
            inputs["attention_mask"],
            language=language,
            audio_chunk_index=inputs["audio_chunk_index"],
        )
        chunks = aligned[0]["chunks"]
        if not chunks:
            raise RuntimeError(aligned[0].get("alignment_error") or "Cohere returned text without word timings")
        for chunk in chunks:
            start, end = chunk["timestamp"]
            words.append({"text": chunk["text"], "start": start, "end": end})
    args.output.write_text(json.dumps(words, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main()
