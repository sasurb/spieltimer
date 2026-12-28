#!/usr/bin/env bash
# Lädt die sechs Stimmen für die Ansagen nach website/stimmen/.
# Sie liegen wegen ihrer Größe (zusammen rund 85 MB) nicht im Repository.
# Herkunft und Lizenzen: website/stimme/LIZENZEN.txt
set -euo pipefail
cd "$(dirname "$0")/.."
QUELLE=https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models
ZIEL=website/stimmen
mkdir -p "$ZIEL"

holen() {
  local name="$1" modell="$2" pruefsumme="$3" tmp
  if [ -f "$ZIEL/$name-1.bin" ] && gzip -dc < "$ZIEL/$name-1.bin" | sha256sum | grep -q "^$pruefsumme"; then
    echo "$name: vorhanden"
    return
  fi
  tmp=$(mktemp -d)
  curl -fsSL --retry 3 --max-time 300 -o "$tmp/modell.tar.bz2" "$QUELLE/vits-piper-de_DE-$modell-int8.tar.bz2"
  tar -xjf "$tmp/modell.tar.bz2" -C "$tmp" --wildcards --strip-components=1 '*/de_DE-*.onnx'
  mv "$tmp/de_DE-$modell.onnx" "$tmp/modell.onnx"
  echo "$pruefsumme  $tmp/modell.onnx" | sha256sum -c --quiet
  gzip -9 -n -c "$tmp/modell.onnx" > "$tmp/fertig"
  mv "$tmp/fertig" "$ZIEL/$name-1.bin"
  chmod 644 "$ZIEL/$name-1.bin"
  rm -rf "$tmp"
  echo "$name: geladen"
}

auftraege=()
holen thorsten thorsten_emotional-medium cad566364a227548f87b333ea8f70ba8e96618d3110010dc065a9448a2244873 & auftraege+=($!)
holen kerstin kerstin-low d1a9d6a3db8484a8c0f2019388b42c3801daa8847c2b082524d10bcedf879e6a & auftraege+=($!)
holen karlsson karlsson-low 13f8faf5f782fe2de0ef9848a70af33141f5f56597d6e1ef606a3de3bb894e21 & auftraege+=($!)
holen miro miro-high 7c70879b9d0247185e85aec60fc00cd3e0a6082e1f43e59fe4a367e4420a7f2b & auftraege+=($!)
holen ramona ramona-low 501bade50bfa0f098fdc571a5cbefe679c39501e265c2a7fc736166ba9871419 & auftraege+=($!)
holen dii dii-high dce4061364c5ea5b45de485301beaf625d5ca55b0c9821cef32b3c8ed5d11f4e & auftraege+=($!)
for auftrag in "${auftraege[@]}"; do wait "$auftrag"; done
