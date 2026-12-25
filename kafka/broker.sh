#!/bin/bash
# Keep the container and its log directory alive when the broker JVM dies.
# The app can only request that one numbered broker be held down.
set -eu
pid=
shutdown() {
  if [[ -n $pid ]]; then
    kill -TERM "$pid" 2>/dev/null || true
    wait "$pid" || true
  fi
  exit 0
}
trap shutdown INT TERM
while true; do
  down=
  expiry=
  if [[ -f /lab-control/down ]]; then
    read -r down expiry owner < /lab-control/down || down=
    if [[ ! $expiry =~ ^[0-9]+$ || $expiry -le $(date +%s) ]]; then down=; fi
  fi
  if [[ $down == "$KAFKA_NODE_ID" ]]; then
    if [[ -n $pid ]]; then
      echo "Lab stopping Kafka broker $KAFKA_NODE_ID"
      kill -KILL "$pid"
      wait "$pid" || true
      pid=
    fi
  elif [[ -z $pid ]]; then
    /etc/kafka/docker/run &
    pid=$!
  elif ! kill -0 "$pid" 2>/dev/null; then
    wait "$pid"
    exit 1
  fi
  sleep 0.4
done
