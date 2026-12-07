# /// script
# requires-python = ">=3.11"
# dependencies = [
#   "transformers[torch] @ https://github.com/huggingface/transformers/archive/39bae62e69e3d9414f6bbe397c6c7feddd8efeb7.tar.gz",
#   "accelerate",
#   "torchaudio",
#   "numpy",
# ]
# ///
"""Download the pinned model, or transcribe a 16 kHz mono PCM WAV to timed words."""
import argparse
import json
import os
import sys
import wave
from pathlib import Path

LANGUAGES = "ar de el en es fr it ja ko nl pl pt vi zh".split()


def timed_words(chunks):
    words = []
    skipped = 0
    for chunk in chunks:
        timestamp = chunk.get("timestamp")
        if timestamp is None or any(value is None for value in timestamp):
            skipped += 1
            continue
        start, end = timestamp
        words.append({"text": chunk["text"], "start": start, "end": end})
    if skipped:
        print(f"cohere: skipped {skipped} of {len(chunks)} chunks without timestamps", file=sys.stderr, flush=True)
    return words


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("audio", type=Path, nargs="?")
    parser.add_argument("output", type=Path, nargs="?")
    parser.add_argument("--language", choices=LANGUAGES)
    parser.add_argument("--download-only", action="store_true")
    parser.add_argument("--model", required=True)
    parser.add_argument("--revision")
    args = parser.parse_args()
    if args.download_only:
        if not args.revision:
            parser.error("--download-only requires a pinned --revision")
        # The resumable HTTP download exposes received bytes in the incomplete cache blob.
        os.environ["HF_HUB_DISABLE_XET"] = "1"
        from huggingface_hub import snapshot_download

        print("cohere: downloading", file=sys.stderr, flush=True)
        snapshot_download(
            args.model,
            revision=args.revision,
            allow_patterns=["*.json", "*.jinja", "model.safetensors"],
        )
        return

    if args.audio is None or args.output is None or args.language is None:
        parser.error("transcription requires audio, output and a supported --language")

    import numpy as np
    import torch
    from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor

    language = args.language
    with wave.open(str(args.audio), "rb") as wav:
        if (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (16000, 1, 2):
            parser.error("expected a 16 kHz mono 16-bit PCM WAV")
        samples = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(np.float32) / 32768

    device = "mps" if torch.backends.mps.is_available() else "cpu"
    dtype = torch.float16 if device == "mps" else torch.float32
    processor = AutoProcessor.from_pretrained(args.model, local_files_only=True)
    model = AutoModelForSpeechSeq2Seq.from_pretrained(args.model, local_files_only=True, dtype=dtype).to(device)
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
        # Alignment merges all chunks into one result per input audio file.
        chunks = aligned[0]["chunks"]
        if not chunks:
            raise RuntimeError(aligned[0].get("alignment_error") or "Cohere returned text without word timings")
        words = timed_words(chunks)
        if not words:
            raise RuntimeError("Cohere returned text without word timings")
    args.output.write_text(json.dumps(words, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main()
