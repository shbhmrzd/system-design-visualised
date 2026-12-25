#!/bin/sh
# Run from any directory with Docker and JDK 17+.
set -eu
cd "$(dirname "$0")"
image=flink@sha256:ee90699f8113601b79f96c4dc7b33de98dccc057ac06b40405af4d49f61c5f64
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
docker run --rm --entrypoint cat "$image" /opt/flink/lib/flink-dist-2.3.0.jar > "$work/flink.jar"
mkdir "$work/classes"
javac --release 17 -cp "$work/flink.jar" -d "$work/classes" SalesWindows.java
docker run --rm -v "$work/classes:/classes:ro" --entrypoint java "$image" \
  -cp '/classes:/opt/flink/lib/*' SalesWindows
