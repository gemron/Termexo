# Follows inspect.sh in the same shell. No user-supplied shell fragments.
[ "$version" = "$expected" ] && [ "$arch" = "$target" ] || fail stale
[ "${current_pin:-}" = "$expected_pin" ] || fail cert
umask 077
if [ "$create" = yes ] && [ "$project" = blocked ]; then fail directory; fi
if [ "$action" != pair ]; then
  [ "$busy" = 0 ] || fail busy
  [ "$free" -ge 76800 ] || fail space
fi
lock=/tmp/termexo-setup.lock
mkdir "$lock" || fail locked
backup=
stage=
restore=no
replaced=no
new_install=no
added_group=no
added_user=no
added_project=no
wait_stopped() {
  for n in $(seq 1 30); do
    alive=no
    for p in /proc/[0-9]*/exe; do
      exe=$(readlink "$p" 2>/dev/null || :)
      case "$exe" in "$bin"|"$bin"\ \(deleted\)) alive=yes; break;; esac
    done
    [ "$alive" = no ] && return 0
    sleep 1
  done
  return 1
}
wait_started() {
  for n in $(seq 1 10); do
    if "$svc" status >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}
cleanup() {
  code=$?
  trap - EXIT HUP INT TERM
  set +e
  if [ "$added_project" = yes ]; then rmdir /home/proj; fi
  if [ "$restore" = yes ]; then
    "$svc" stop >/dev/null 2>&1
    wait_stopped &&
      { [ "$replaced" = no ] || mv -f "$stage/previous" "$bin"; } &&
      "$svc" start >/dev/null &&
      wait_started &&
      echo ROLLED_BACK || echo ERROR=rollback
  fi
  if [ "$new_install" = yes ]; then
    if [ -x "$svc" ]; then
      "$svc" stop >/dev/null 2>&1
      wait_stopped
      "$svc" disable >/dev/null 2>&1
    fi
    # Only paths checked as absent on entry. Preserve any generated data for recovery.
    if [ -e "$base" ]; then
      recovery=$(mktemp -d /opt/termexo-incomplete.XXXXXX) && mv "$base" "$recovery/termexo" && echo "RECOVERY=$recovery"
    fi
    rm -f /etc/config/termexo /etc/init.d/termexo
    if [ "$added_user" = yes ]; then userdel termexo; fi
    if [ "$added_group" = yes ]; then groupdel termexo; fi
  fi
  if [ -n "$stage" ]; then rm -f "$stage/new" "$stage/previous"; rmdir "$stage";fi
  rmdir "$lock"
  exit "$code"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
if [ "$action" != pair ]; then
  if [ ! -d /opt ]; then mkdir -m 0755 /opt; fi
  stage=$(mktemp -d "$volume/.termexo-stage.XXXXXX")
  echo RECEIVE
  cat > "$stage/new"
  [ "$(sha256sum "$stage/new" | awk '{print $1}')" = "$hash" ] || fail hash
  chmod 0755 "$stage/new"
fi
if [ "$action" = install ]; then
  [ ! -e "$base" ] && [ ! -e "$svc" ] && [ ! -e /etc/config/termexo ] || fail stale
  new_install=yes
  groupadd -r termexo && added_group=yes || fail account
  useradd -r -N -M -g termexo -d /opt/termexo/home -s /bin/sh termexo && added_user=yes || fail account
  mkdir -m 0755 "$base" "$base/bin"
  mkdir -m 0700 "$base/home"
  chown termexo:termexo "$base/home"
  cat > "$svc" <<'TERMEXO_INIT'
@INIT@
TERMEXO_INIT
  chmod 0755 "$svc"
  cat > /etc/config/termexo <<TERMEXO_UCI
config service 'server'
    option bind '$addr'
    option port '7420'
    option relay_only '0'
TERMEXO_UCI
elif [ "$action" = upgrade ]; then
  [ "$(readlink /proc/$pid/exe)" = "$bin" ] || fail stale
  backup=$(mktemp -d "$base/backup-$version-XXXXXX")
  echo "BACKUP=$backup"
  cp -p "$bin" "$backup/termexo-server" || fail backup
  cp -p "$svc" "$backup/init-script" || fail backup
  cp -p /etc/config/termexo "$backup/config" || fail backup
  [ "$(sha256sum "$bin" | awk '{print $1}')" = "$(sha256sum "$backup/termexo-server" | awk '{print $1}')" ] || fail backup
  # Reserve a rollback copy before stopping. A full data backup must not prevent restart.
  ln "$bin" "$stage/previous" 2>/dev/null || cp -p "$bin" "$stage/previous" || fail backup
  if has_children; then fail busy; fi
  "$svc" stop || fail stop
  restore=yes
  wait_stopped || fail stop
  data=$base/home/.termexo-server
  [ ! -L "$data" ] && [ ! -L "$data/remote" ] || fail backup
  mkdir -m 0700 "$backup/data" || fail backup
  for file in "$data"/* "$data"/.[!.]* "$data"/..?*; do
    [ -e "$file" ] || continue
    [ "${file##*/}" != agents ] || continue
    cp -a "$file" "$backup/data/" || fail backup
  done
  [ -f "$backup/data/remote/cert.pem" ] || fail backup
fi
if [ "$action" != pair ]; then
  mv -f "$stage/new" "$bin"
  replaced=yes
  [ "$(su -s /bin/sh termexo -c '/opt/termexo/bin/termexo-server --version')" = "$release" ] || fail version
  "$svc" start || fail start
  for n in $(seq 1 24); do
    if openssl s_client -connect "$addr:7420" </dev/null 2>/dev/null | openssl x509 -noout 2>/dev/null; then break; fi
    sleep 1
  done
  "$svc" status >/dev/null || fail start
fi
pin=$(su -s /bin/sh termexo -c 'openssl x509 -in /opt/termexo/home/.termexo-server/remote/cert.pem -noout -sha256 -fingerprint' | cut -d= -f2)
served=$(openssl s_client -connect "$addr:7420" </dev/null 2>/dev/null | openssl x509 -noout -sha256 -fingerprint 2>/dev/null | cut -d= -f2)
[ -n "$pin" ] && [ "$served" = "$pin" ] || fail cert
[ -z "$expected_pin" ] || [ "$(echo "$pin" | tr -d : | tr A-F a-f)" = "$expected_pin" ] || fail cert
token=$(su -s /bin/sh termexo -c 'HOME=/opt/termexo/home /opt/termexo/bin/termexo-server token') || fail token
[ -n "$token" ] || fail token
if [ "$create" = yes ] && [ "$project" = missing ]; then
  if [ ! -e /home ]; then mkdir -m 0755 /home; fi
  [ ! -L /home ] && root_owned /home || fail directory
  mkdir -m 0700 /home/proj || fail directory
  added_project=yes
  chown termexo:termexo /home/proj || fail directory
fi
if [ "$new_install" = yes ]; then "$svc" enable || fail start; fi
added_project=no
new_install=no
restore=no
printf 'PIN=%s\nTOKEN=%s\n' "$pin" "$token"
