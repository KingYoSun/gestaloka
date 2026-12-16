#!/bin/sh
# DockerとCIで同じLinux版のコンパイラを使う。実行イメージには含めない。
set -eu
tag=$(cut -d: -f2 proofs/lean-toolchain)
case "$(uname -m)" in
  x86_64) platform=linux
    sha=b14f5e5159219dd1a1956c3b806813319f5e94ccd5bdfd56f54520609a5bb5ec ;;
  aarch64) platform=linux_aarch64
    sha=237f8ef43fb40d16681871fb04b2c56f023afc02a5a3877831d35dd493823c23 ;;
  *) echo "Leanの配布対象外のCPUです" >&2; exit 1 ;;
esac
archive=$(mktemp)
trap 'rm -f "$archive"' EXIT
curl -fsSL --http1.1 --retry 3 --retry-all-errors "https://github.com/leanprover/lean4/releases/download/$tag/lean-${tag#v}-$platform.tar.zst" -o "$archive"
echo "$sha  $archive" | sha256sum --check
mkdir -p "$1"
tar --zstd -xf "$archive" --strip-components=1 -C "$1"
