# Read-only inventory for the standard Termexo procd layout.
set -eu
fail() { echo "ERROR=$1"; exit 1; }
[ "$(id -u)" = 0 ] && [ -f /etc/openwrt_release ] && [ -x /sbin/procd ] || fail platform
arch=$(uname -m)
case "$arch" in aarch64|x86_64) ;; *) fail platform;; esac
for tool in su sha256sum openssl stat mktemp; do command -v "$tool" >/dev/null || fail tools; done
base=/opt/termexo
bin=$base/bin/termexo-server
svc=/etc/init.d/termexo
root_owned() {
  [ ! -L "$1" ] && [ "$(stat -c %u "$1")" = 0 ] &&
    [ "$((0$(stat -c %a "$1") & 022))" = 0 ]
}
for d in /opt "$base" "$base/bin" "$bin" "$svc" /etc/config/termexo /home; do
  [ ! -L "$d" ] || fail layout
  if [ -e "$d" ]; then root_owned "$d" || fail layout; fi
done
if [ -x "$bin" ] && [ -x "$svc" ]; then
  [ -f /etc/config/termexo ] && [ -d "$base/home" ] && [ ! -L "$base/home" ] || fail layout
  [ ! -L "$base/home/.termexo-server" ] || fail layout
  [ "$(uci -q get termexo.server.bind)" = "$addr" ] || fail layout
  [ "$(uci -q get termexo.server.port)" = 7420 ] || fail layout
  [ "$(uci -q get termexo.server.relay_only || echo 0)" != 1 ] || fail layout
  grep -Fq '/opt/termexo/bin/termexo-server serve' "$svc" || fail layout
  grep -Fq 'procd_set_param user termexo' "$svc" || fail layout
  [ "$(id -u termexo)" -ne 0 ] && [ "$(stat -c %u "$base/home")" = "$(id -u termexo)" ] || fail layout
  version=$(su -s /bin/sh termexo -c '/opt/termexo/bin/termexo-server --version') || fail layout
  [ "$version" != none ] || fail version
  current_pin=$(su -s /bin/sh termexo -c 'openssl x509 -in /opt/termexo/home/.termexo-server/remote/cert.pem -noout -sha256 -fingerprint' | cut -d= -f2 | tr -d : | tr A-F a-f)
  [ -n "$current_pin" ] || fail cert
  echo "CURRENT_PIN=$current_pin"
  volume=$base/bin
else
  [ ! -e "$base" ] && [ ! -e "$svc" ] && [ ! -e /etc/config/termexo ] || fail layout
  if id termexo >/dev/null 2>&1 || grep -q '^termexo:' /etc/group; then fail layout; fi
  for tool in useradd groupadd userdel groupdel; do command -v "$tool" >/dev/null || fail tools; done
  ip -4 addr show | awk -v ip="$addr" '$1=="inet" {split($2,a,"/");if(a[1]==ip) ok=1} END{exit !ok}' || fail address
  version=none
  volume=/opt
  if [ ! -d /opt ]; then volume=/; fi
fi
free=$(df -Pk "$volume" | tail -n 1 | awk '{print $4}')
project=missing
if [ -e /home/proj ] || [ -L /home/proj ]; then
  project=blocked
  if [ "$version" != none ] && [ ! -L /home/proj ] && su -s /bin/sh termexo -c 'test -d /home/proj && test -r /home/proj && test -w /home/proj && test -x /home/proj'; then project=ready; fi
fi
busy=0
pid=
for p in /proc/[0-9]*/exe; do
  exe=$(readlink "$p" 2>/dev/null || :)
  case "$exe" in
    "$bin")
      [ -z "$pid" ] || fail layout
      dir=${p%/exe}; pid=${dir##*/}
      [ "$(awk '/^Uid:/{print $2}' "$dir/status")" = "$(id -u termexo)" ] || fail layout
      for t in "$dir"/task/*/children; do
        if [ -r "$t" ] && [ -n "$(cat "$t")" ]; then busy=1; fi
      done;;
    */termexo-server|*/termexo-server\ \(deleted\)) fail layout;;
  esac
done
if [ "$version" != none ] && [ -z "$pid" ]; then fail stopped; fi
has_children() {
  # OpenWrt kernels do not always expose task/*/children.
  for status in /proc/[0-9]*/status; do
    [ -r "$status" ] || continue
    while read -r key value rest; do
      if [ "$key" = PPid: ]; then
        if [ "$value" = "$pid" ]; then return 0; fi
        break
      fi
    done < "$status" 2>/dev/null || :
  done
  return 1
}
if [ -n "$pid" ] && has_children; then busy=1; fi
echo "ARCH=$arch"
echo "VERSION=$version"
echo "FREE=$free"
echo "PROJECT=$project"
echo "BUSY=$busy"
