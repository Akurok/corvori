# Build on a native Linux runner for each sidecar architecture.
let
  pkgs = import (builtins.fetchTarball
    "https://github.com/NixOS/nixpkgs/archive/0dc498bfe49baeb18b0f9891e800b53bb2603193.tar.gz") {};
  inherit (pkgs.pkgsStatic) bubblewrap;
in pkgs.runCommand "corvori-linux-sandbox-helpers" {
  nativeBuildInputs = [ pkgs.binutils ];
} ''
  mkdir -p "$out/sources"
  install -m 755 ${bubblewrap}/bin/bwrap "$out/"
  if readelf -l "$out/bwrap" | grep -q INTERP || readelf -d "$out/bwrap" | grep -q NEEDED; then
    echo "Bubblewrap must run without host libraries" >&2
    exit 1
  fi
  tar -czf "$out/sources/bubblewrap-${bubblewrap.version}.tar.gz" -C ${dirOf (toString bubblewrap.src)} ${baseNameOf (toString bubblewrap.src)}
  cd "$out"
  sha256sum bwrap > SHA256SUMS
''
