#!/bin/sh
set -eu

vm_name="BlameRuntime"
runtime_home="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
manifest_path="$runtime_home/manifest.json"
runtime_version="$(sed -n 's/.*"runtimeVersion"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$manifest_path" | head -n 1)"
runtime_version="${runtime_version:-1}"
runtime_agent_version="$(sed -n 's/.*"runtimeAgentVersion"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$manifest_path" | head -n 1)"
runtime_agent_version="${runtime_agent_version:-1}"
semantic_harness_payload="$runtime_home/payloads/blame-semantic-harness.tgz"
semantic_harness_sha256="$(shasum -a 256 "$semantic_harness_payload" 2>/dev/null | awk '{ print $1 }')"
lima_state_home="${LIMA_HOME:-$HOME/Library/Application Support/Blame/runtime/lima}"
lima_install_home="${BLAME_LIMA_INSTALL_DIR:-$HOME/Library/Application Support/Blame/runtime/tools/lima}"
lima_action="Install Blame again with its verified Lima runtime bundle, then run Blame runtime setup again."
vm_action="Create or repair the BlameRuntime Lima VM from Blame runtime setup."
repair_action="Repair BlameRuntime from Blame runtime setup."
mount_action="Reset BlameRuntime from Blame runtime setup so macOS project folders are mounted."

json_escape() {
  printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'
}

new_check() {
  name="$(json_escape "$1")"
  status="$(json_escape "$2")"
  action="${3:-}"
  if [ -n "$action" ]; then
    printf '{"name":"%s","status":"%s","action":"%s"}' "$name" "$status" "$(json_escape "$action")"
  else
    printf '{"name":"%s","status":"%s"}' "$name" "$status"
  fi
}

append_check() {
  check="$1"
  if [ -n "${checks:-}" ]; then
    checks="$checks,$check"
  else
    checks="$check"
  fi
}

write_status() {
  status="$1"
  action="${2:-}"
  if [ -n "$action" ]; then
    printf '{"status":"%s","checks":[%s],"action":"%s"}\n' "$(json_escape "$status")" "${checks:-}" "$(json_escape "$action")"
  else
    printf '{"status":"%s","checks":[%s]}\n' "$(json_escape "$status")" "${checks:-}"
  fi
}

write_runtime_progress() {
  phase="$1"
  completed_bytes="${2:-0}"
  total_bytes="${3:-0}"
  if [ "$total_bytes" -gt 0 ]; then
    percent=$((completed_bytes * 100 / total_bytes))
    if [ "$percent" -gt 100 ]; then
      percent=100
    fi
    printf 'BLAME_RUNTIME_PROGRESS {"phase":"%s","completedBytes":%s,"totalBytes":%s,"percent":%s}\n' \
      "$phase" "$completed_bytes" "$total_bytes" "$percent"
    return
  fi
  printf 'BLAME_RUNTIME_PROGRESS {"phase":"%s"}\n' "$phase"
}

limactl_path() {
  for candidate in \
    "${BLAME_LIMA_BIN:-}" \
    "${BLAME_LIMA_BIN_DIR:-}/limactl" \
    "${BLAME_LIMA_BUNDLE_DIR:-}/bin/limactl" \
    "$runtime_home/lima/bundle/bin/limactl" \
    "$lima_install_home/bin/limactl" \
    "$runtime_home/lima/bin/limactl"
  do
    if usable_lima_bin "$candidate"; then
      printf '%s' "$candidate"
      return
    fi
  done
}

usable_lima_bin() {
  candidate="$1"
  if [ -z "$candidate" ] || [ ! -x "$candidate" ]; then
    return 1
  fi
  LIMA_HOME="$lima_state_home" \
    PATH="$(dirname "$candidate"):$PATH" \
    "$candidate" --version >/dev/null 2>&1 &&
    LIMA_HOME="$lima_state_home" \
      PATH="$(dirname "$candidate"):$PATH" \
      "$candidate" list --json >/dev/null 2>&1
}

with_lima_environment() {
  limactl="$(limactl_path)"
  if [ -z "$limactl" ]; then
    return 1
  fi
  export LIMA_HOME="$lima_state_home"
  export PATH="$(dirname "$limactl"):$PATH"
  "$limactl" "$@"
}

test_lima_available() {
  with_lima_environment --version >/dev/null 2>&1
}

install_lima_bundle() {
  if test_lima_available; then
    return
  fi
  printf '%s\n' "$lima_action" >&2
  exit 1
}

vm_json() {
  with_lima_environment list --json "$vm_name" 2>/dev/null || true
}

vm_status() {
  vm_json | sed -n 's/.*"status"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1
}

test_vm_present() {
  [ -n "$(vm_json)" ]
}

# A create that stopped part way (the app quit during the download) leaves
# an instance with no disk: it is not installed yet. Starting it downloads
# the image, which resumes the install.
test_vm_has_disk() {
  vm_directory="$lima_state_home/$vm_name"
  for disk_file in disk diffdisk basedisk; do
    if [ -e "$vm_directory/$disk_file" ]; then
      return 0
    fi
  done
  return 1
}

test_vm_running() {
  [ "$(vm_status)" = "Running" ]
}

add_vm_checks() {
  output="$(with_lima_environment shell "$vm_name" sudo -n sh -s -- "$HOME/Library/Application Support/Blame" "$runtime_version" "$runtime_agent_version" "$semantic_harness_sha256" <<'EOF' 2>/dev/null || true
host_mount="$1"
runtime_version="$2"
runtime_agent_version="$3"
semantic_harness_sha256="$4"
check() {
  name="$1"
  shift
  if "$@" >/dev/null 2>&1; then
    printf '%s\tavailable\n' "$name"
  else
    printf '%s\tmissing\n' "$name"
  fi
}
check host-home test -d "$host_mount"
check agent test -x /usr/local/bin/blame-runtime-agent
check agent-version sh -lc 'test "$(blame-runtime-agent agent-version 2>/dev/null)" = "$1"' sh "$runtime_agent_version"
check runtime-version sh -lc 'test "$(cat /etc/blame-runtime-version 2>/dev/null)" = "$1"' sh "$runtime_version"
check docker sh -lc 'command -v dockerd >/dev/null 2>&1 && command -v docker >/dev/null 2>&1'
check docker-compose sh -lc 'docker compose version >/dev/null 2>&1'
check git sh -lc 'command -v git >/dev/null 2>&1'
check semantic-harness sh -lc 'command -v blame-semantic-harness >/dev/null 2>&1 && test "$(cat /etc/blame-semantic-harness-sha256 2>/dev/null)" = "$1"' sh "$semantic_harness_sha256"
check package-managers sh -lc 'test "$(/opt/blame/package-managers/pnpm/12.15.0/bin/pnpm --version 2>/dev/null)" = "12.15.0" && test "$(/opt/blame/package-managers/npm/12.2.1/bin/npm --version 2>/dev/null)" = "12.2.1" && test "$(/opt/blame/package-managers/yarn/1.22.22/bin/yarn --version 2>/dev/null)" = "1.22.22"'
check gh sh -lc '/usr/local/bin/gh --version 2>/dev/null | head -n 1 | grep -q "^gh version 2.103.3 "'
EOF
)"
  if [ -z "$output" ]; then
    for name in agent agent-version runtime-version docker docker-compose git semantic-harness package-managers gh; do
      append_check "$(new_check "$name" "missing" "$repair_action")"
    done
    return
  fi
  old_ifs="$IFS"
  IFS='
'
  for line in $output; do
    IFS="$old_ifs"
    name="$(printf '%s' "$line" | cut -f 1)"
    status="$(printf '%s' "$line" | cut -f 2)"
    if [ -z "$name" ]; then
      continue
    fi
    if [ "$status" = "available" ]; then
      append_check "$(new_check "$name" "$status")"
    elif [ "$name" = "host-home" ]; then
      append_check "$(new_check "$name" "missing" "$mount_action")"
    else
      append_check "$(new_check "$name" "missing" "$repair_action")"
    fi
    IFS='
'
  done
  IFS="$old_ifs"
}

runtime_status() {
  checks=""
  if ! test_lima_available; then
    append_check "$(new_check "lima" "missing" "$lima_action")"
    write_status "missing" "$lima_action"
    return
  fi
  append_check "$(new_check "lima" "available")"
  if ! test_vm_present || ! test_vm_has_disk; then
    append_check "$(new_check "vm" "missing" "$vm_action")"
    write_status "missing" "$vm_action"
    return
  fi
  if ! test_vm_running; then
    append_check "$(new_check "vm" "unavailable" "$vm_action")"
    write_status "repairable" "$vm_action"
    return
  fi
  append_check "$(new_check "vm" "available")"
  add_vm_checks
  if printf '%s' "$checks" | grep -q '"status":"missing"'; then
    write_status "repairable" "$repair_action"
    return
  fi
  write_status "ready"
}

assert_lima_available() {
  if test_lima_available; then
    return
  fi
  printf '%s\n' "$lima_action" >&2
  exit 1
}

runtime_image_url() {
  architecture="$(uname -m)"
  case "$architecture" in
    arm64 | aarch64) architecture="aarch64" ;;
    amd64 | x86_64) architecture="x86_64" ;;
  esac
  awk -v architecture="$architecture" '
    $1 == "-" && $2 == "location:" {
      location = $3
      gsub(/"/, "", location)
    }
    $1 == "arch:" {
      image_architecture = $2
      gsub(/"/, "", image_architecture)
      if (image_architecture == architecture) {
        print location
        exit
      }
    }
  ' "$runtime_home/lima/blame-runtime.yaml"
}

remote_content_length() {
  url="$1"
  curl -fsSIL --connect-timeout 3 --max-time 5 "$url" 2>/dev/null |
    tr -d '\r' |
    awk 'tolower($1) == "content-length:" { content_length = $2 } END {
      if (content_length ~ /^[0-9]+$/) print content_length
    }'
}

lima_download_cache_directory() {
  url="$1"
  cache_key="$(printf '%s' "$url" | shasum -a 256 | awk '{ print $1 }')"
  printf '%s/Library/Caches/lima/download/by-url-sha256/%s' "$HOME" "$cache_key"
}

file_size() {
  if file_bytes="$(stat -f '%z' "$1" 2>/dev/null)"; then
    printf '%s' "$file_bytes"
    return
  fi
  if file_bytes="$(stat -c '%s' "$1" 2>/dev/null)"; then
    printf '%s' "$file_bytes"
    return
  fi
  printf '0'
}

downloaded_cache_bytes() {
  cache_directory="$1"
  largest_size=0
  for candidate in "$cache_directory"/data.tmp.* "$cache_directory"/data; do
    if [ ! -f "$candidate" ]; then
      continue
    fi
    candidate_size="$(file_size "$candidate")"
    if [ "$candidate_size" -gt "$largest_size" ]; then
      largest_size="$candidate_size"
    fi
  done
  printf '%s' "$largest_size"
}

monitor_lima_download() {
  process_id="$1"
  image_url="$(runtime_image_url)"
  if [ -z "$image_url" ] ||
    ! command -v curl >/dev/null 2>&1 ||
    ! command -v shasum >/dev/null 2>&1; then
    wait_for_process "$process_id"
    return
  fi
  cache_directory="$(lima_download_cache_directory "$image_url")"
  if [ -f "$cache_directory/data" ]; then
    total_bytes="$(file_size "$cache_directory/data")"
  else
    total_bytes="$(remote_content_length "$image_url")"
  fi
  previous_bytes=-1
  while kill -0 "$process_id" 2>/dev/null; do
    completed_bytes="$(downloaded_cache_bytes "$cache_directory")"
    if [ "$completed_bytes" != "$previous_bytes" ]; then
      write_download_progress "$cache_directory" "$completed_bytes" "${total_bytes:-0}"
      previous_bytes="$completed_bytes"
    fi
    sleep 1
  done
  completed_bytes="$(downloaded_cache_bytes "$cache_directory")"
  write_download_progress "$cache_directory" "$completed_bytes" "${total_bytes:-0}"
}

write_download_progress() {
  cache_directory="$1"
  completed_bytes="$2"
  total_bytes="$3"
  if [ -f "$cache_directory/data" ]; then
    write_runtime_progress "installing" "$completed_bytes" "$total_bytes"
    return
  fi
  if [ "$total_bytes" -gt 0 ] && [ "$completed_bytes" -ge "$total_bytes" ]; then
    write_runtime_progress "verifying" "$completed_bytes" "$total_bytes"
    return
  fi
  write_runtime_progress "downloading" "$completed_bytes" "$total_bytes"
}

wait_for_process() {
  process_id="$1"
  while kill -0 "$process_id" 2>/dev/null; do
    sleep 1
  done
}

# Lima's default is 4 CPUs and 4 GiB whatever the Mac. Idle vCPUs cost the
# Mac nothing, so give installs and dev servers about half of its cores. The
# VM keeps every page it touches until it stops: take a quarter of the RAM.
vm_cpus() {
  host_cpus="$(sysctl -n hw.ncpu 2>/dev/null || echo 8)"
  clamp $((host_cpus / 2 + 1)) 4 8
}

vm_memory_gib() {
  host_bytes="$(sysctl -n hw.memsize 2>/dev/null || echo 17179869184)"
  clamp $((host_bytes / 1073741824 / 4)) 4 8
}

clamp() {
  if [ "$1" -lt "$2" ]; then
    printf '%s\n' "$2"
  elif [ "$1" -gt "$3" ]; then
    printf '%s\n' "$3"
  else
    printf '%s\n' "$1"
  fi
}

vm_json_number() {
  vm_json | sed -n "s/.*\"$1\"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p" | head -n 1
}

# A VM created before this sizing, or on a Mac since upgraded, takes the new
# size at its next start. Lima can only change a stopped VM.
resize_stopped_vm() {
  cpus="$(vm_cpus)"
  memory_gib="$(vm_memory_gib)"
  if [ "$(vm_json_number cpus)" = "$cpus" ] &&
    [ "$(vm_json_number memory)" = "$((memory_gib * 1073741824))" ]; then
    return
  fi
  with_lima_environment edit --tty=false --cpus "$cpus" --memory "$memory_gib" "$vm_name" >/dev/null ||
    printf '%s\n' "Could not resize Blame Runtime; starting it at its current size." >&2
}

create_vm() {
  write_runtime_progress "downloading"
  with_lima_environment create \
    --name "$vm_name" \
    --tty=false \
    --cpus "$(vm_cpus)" \
    --memory "$(vm_memory_gib)" \
    "$runtime_home/lima/blame-runtime.yaml" &
  create_process_id=$!
  monitor_lima_download "$create_process_id"
  if wait "$create_process_id"; then
    write_runtime_progress "installing"
    return
  else
    return "$?"
  fi
}

# Finishes an interrupted create: `limactl start` downloads the missing
# image (into Lima's cache, where an earlier partial download is not
# reused) and boots the VM.
resume_vm_download() {
  write_runtime_progress "downloading"
  with_lima_environment start --tty=false "$vm_name" &
  start_process_id=$!
  monitor_lima_download "$start_process_id"
  if wait "$start_process_id"; then
    write_runtime_progress "installing"
    return
  else
    return "$?"
  fi
}

# macOS shlock claims a PID file atomically and recovers dead owners. This
# also orders a detached stop from the previous app against the next start.
lock_lifecycle() {
  mkdir -p "$lima_state_home"
  lifecycle_lock="$lima_state_home/.blame-lifecycle.lock"
  command -v shlock >/dev/null 2>&1 || {
    printf '%s\n' "The macOS shlock utility is required to manage Blame Runtime." >&2
    exit 1
  }
  lock_attempt=0
  until shlock -p "$$" -f "$lifecycle_lock"; do
    lock_attempt=$((lock_attempt + 1))
    if [ "$lock_attempt" -ge 1800 ]; then
      printf '%s\n' "Timed out waiting for another Blame Runtime operation." >&2
      exit 1
    fi
    sleep 1
  done
  trap 'rm -f "$lifecycle_lock"' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
}

wait_for_guest() {
  guest_attempt=0
  until with_lima_environment shell "$vm_name" true; do
    guest_attempt=$((guest_attempt + 1))
    if [ "$guest_attempt" -ge 30 ]; then
      printf '%s\n' "Blame Runtime started but its SSH connection is not ready." >&2
      return 1
    fi
    sleep 1
  done
}

ensure_vm() {
  install_lima_bundle
  assert_lima_available
  mkdir -p "$lima_state_home"
  if ! test_vm_present; then
    create_vm
  elif ! test_vm_has_disk; then
    resume_vm_download
  fi
  if ! test_vm_running; then
    write_runtime_progress "starting"
    resize_stopped_vm
    with_lima_environment start "$vm_name"
  fi
  wait_for_guest
}

require_payload() {
  if [ ! -f "$semantic_harness_payload" ]; then
    printf '%s\n' "Blame semantic harness runtime payload is missing." >&2
    exit 1
  fi
}

copy_payload() {
  # Use the same SSH transport as commands instead of scp's separate SFTP
  # session. Publish only a complete, checksum-verified upload; retrying a
  # disconnected transfer cannot leave a partial archive for provisioning.
  copy_attempt=0
  while :; do
    if with_lima_environment shell "$vm_name" sudo -n sh -c '
      set -eu
      payload=$(mktemp /tmp/blame-semantic-harness.XXXXXX)
      trap '\''rm -f "$payload"'\'' EXIT
      cat >"$payload"
      printf "%s  %s\n" "$1" "$payload" | sha256sum -c - >/dev/null
      chmod 644 "$payload"
      mv -f "$payload" /tmp/blame-semantic-harness.tgz
    ' sh "$semantic_harness_sha256" <"$semantic_harness_payload"; then
      return
    fi
    copy_attempt=$((copy_attempt + 1))
    if [ "$copy_attempt" -ge 3 ]; then
      printf '%s\n' "Could not transfer the Blame Runtime payload after 3 attempts." >&2
      return 1
    fi
    sleep 1
    wait_for_guest
  done
}

invoke_provisioner() {
  provisioner="$runtime_home/scripts/provision-blame-runtime.sh"
  require_payload
  write_runtime_progress "configuring"
  copy_payload
  with_lima_environment shell "$vm_name" sudo -n sh -s -- "$runtime_version" <"$provisioner"
}

ensure_runtime() {
  ensure_vm
  require_payload
  current_status="$(runtime_status)"
  if [ "${1:-ensure}" = "repair" ] || ! printf '%s' "$current_status" | grep -q '"status":"ready"'; then
    invoke_provisioner
  else
    # A stopped, current VM needs a boot, not a reinstall.
    write_runtime_progress "starting"
    with_lima_environment shell "$vm_name" sudo -n blame-runtime-agent docker-ensure
  fi
  write_runtime_progress "checking"
  runtime_status
}

reset_runtime() {
  assert_lima_available
  if test_vm_present; then
    with_lima_environment delete -f "$vm_name"
  fi
  ensure_runtime
}

# The VM keeps every page of memory it ever touched, even once Linux frees
# it: stopping it when Blame quits gives that memory back to the Mac.
stop_runtime() {
  if ! test_lima_available || ! test_vm_present || ! test_vm_running; then
    return
  fi
  host_agent_pid="$(vm_json_number hostAgentPID)"
  if [ -z "$host_agent_pid" ]; then
    with_lima_environment stop "$vm_name"
    return
  fi
  with_lima_environment stop "$vm_name" &
  stop_process_id=$!
  if wait_for_exit "$host_agent_pid" "${BLAME_LIMA_STOP_SECONDS:-60}"; then
    wait "$stop_process_id"
    return
  fi
  unblock_host_agent "$host_agent_pid"
  # Lima's stop would wait minutes for an exit event a forced stop never sends.
  pkill -TERM -P "$stop_process_id" 2>/dev/null || true
  kill "$stop_process_id" 2>/dev/null || true
  wait "$stop_process_id" 2>/dev/null || true
}

# A stopping host agent forked `ssh -O exit` and the child never ran ssh: it
# spun in the Network framework's fork handler (macOS 27, Lima 2.2.1). The
# agent waited on it for hours with the VM up, and Lima's stop gave up.
# Killing the agent's children lets it finish stopping; a forced stop clears
# an agent that still does not exit.
unblock_host_agent() {
  host_agent_pid="$1"
  pkill -KILL -P "$host_agent_pid" 2>/dev/null || true
  if wait_for_exit "$host_agent_pid" "${BLAME_LIMA_UNBLOCK_SECONDS:-15}"; then
    return
  fi
  # A forced stop kills the agent and would leave its children to launchd.
  pkill -KILL -P "$host_agent_pid" 2>/dev/null || true
  with_lima_environment stop -f "$vm_name"
}

wait_for_exit() {
  process_id="$1"
  remaining_seconds="$2"
  while kill -0 "$process_id" 2>/dev/null; do
    if [ "$remaining_seconds" -le 0 ]; then
      return 1
    fi
    remaining_seconds=$((remaining_seconds - 1))
    sleep 1
  done
}

uninstall_runtime() {
  assert_lima_available
  if test_vm_present; then
    with_lima_environment delete -f "$vm_name"
  fi
  runtime_status
}

invoke_runtime_command() {
  if ! test_vm_present; then
    printf '%s\n' "BlameRuntime is not installed." >&2
    exit 1
  fi
  user="blame"
  case "${1:-}" in
    root)
      shift
      if [ "$#" -eq 0 ]; then
        printf '%s\n' "Missing runtime command." >&2
        exit 1
      fi
      with_lima_environment shell "$vm_name" sudo -n -- "$@"
      exit $?
      ;;
    agent)
      shift
      with_lima_environment shell "$vm_name" sudo -n -- blame-runtime-agent "$@"
      exit $?
      ;;
    compose | container | info | inspect | network | volume)
      user="root"
      ;;
    sh)
      case " $* " in
        *" docker "*) user="root" ;;
      esac
      ;;
  esac
  if [ "$user" = "root" ]; then
    with_lima_environment shell "$vm_name" sudo -n -- "$@"
    exit $?
  fi
  with_lima_environment shell "$vm_name" sudo -n -u blame -- "$@"
  exit $?
}

if [ "$#" -eq 0 ]; then
  runtime_status
  exit 0
fi

case "$1" in
  ensure | repair | reset | uninstall | stop) lock_lifecycle ;;
esac

case "$1" in
  --version)
    printf '%s\n' "blame-lima-runtime $runtime_version"
    ;;
  status)
    runtime_status
    ;;
  ensure)
    ensure_runtime
    ;;
  repair)
    ensure_runtime repair
    ;;
  reset)
    reset_runtime
    ;;
  uninstall)
    uninstall_runtime
    ;;
  stop)
    stop_runtime
    ;;
  *)
    invoke_runtime_command "$@"
    ;;
esac
