/**
 * POSIX/BusyBox shell HTTP/1.1 handler executed INSIDE the isolated Linux VM
 * by `nc -lk -s 127.0.0.1 -p 8080 -e /app/handler.sh`.
 *
 * All note reads, writes, renames, deletes, and grep searches execute directly
 * inside Linux against `/work` (our in-memory Copy-on-Write OverlayFs).
 */
export const NOTES_GUEST_HANDLER_SH = `#!/bin/sh
set -u

WORK="/work"
APP="/app"

send_response() {
  status="$1"
  ctype="$2"
  body_file="$3"
  clen=$(wc -c < "$body_file" | tr -d ' ')
  printf 'HTTP/1.1 %s\\r\\n' "$status"
  printf 'Content-Type: %s\\r\\n' "$ctype"
  printf 'Content-Length: %s\\r\\n' "$clen"
  printf 'Cache-Control: no-store\\r\\n'
  printf 'Connection: close\\r\\n'
  printf '\\r\\n'
  cat "$body_file"
}

send_json() {
  status="$1"
  payload="$2"
  tmp="$TMPDIR/res.json"
  printf '%s' "$payload" > "$tmp"
  send_response "$status" "application/json; charset=utf-8" "$tmp"
}

urldecode() {
  printf '%s' "$1" | awk '
    BEGIN {
      for (i = 0; i < 256; i++) hex[sprintf("%02X", i)] = i
      for (i = 0; i < 256; i++) hex[sprintf("%02x", i)] = i
    }
    {
      s = $0
      gsub(/\\+/, " ", s)
      out = ""
      while (match(s, /%[0-9A-Fa-f][0-9A-Fa-f]/)) {
        out = out substr(s, 1, RSTART - 1)
        code = substr(s, RSTART + 1, 2)
        out = out sprintf("%c", hex[code])
        s = substr(s, RSTART + 3)
      }
      print out s
    }
  '
}

json_escape() {
  printf '%s' "$1" | awk '
    BEGIN { ORS = "" }
    {
      if (NR > 1) printf "\\\\n"
      gsub(/\\\\/, "\\\\\\\\")
      gsub(/"/, "\\\\\\"")
      gsub(/\\r/, "\\\\r")
      gsub(/\\t/, "\\\\t")
      printf "%s", $0
    }
  '
}

get_query_param() {
  query="$1"
  key="$2"
  raw=$(printf '%s' "$query" | awk -v k="$key" '
    BEGIN { RS="&" }
    {
      idx = index($0, "=")
      if (idx > 0 && substr($0, 1, idx - 1) == k) {
        print substr($0, idx + 1)
        exit
      }
    }
  ')
  urldecode "$raw"
}

is_safe_relpath() {
  p="$1"
  [ -n "$p" ] || return 1
  case "$p" in
    /*|*/../*|*/..|../*|..|*\\\\*) return 1 ;;
  esac
  return 0
}

is_md_relpath() {
  is_safe_relpath "$1" || return 1
  case "$1" in
    *.md|*.MD|*.Md|*.mD) return 0 ;;
    *) return 1 ;;
  esac
}

TMPDIR=$(mktemp -d /tmp/sshell-notes.XXXXXX)
trap 'rm -rf "$TMPDIR"' EXIT

# Read HTTP request line
IFS= read -r req_line || exit 0
req_line=$(printf '%s' "$req_line" | tr -d '\\r')
method=$(printf '%s' "$req_line" | awk '{print $1}')
target=$(printf '%s' "$req_line" | awk '{print $2}')

content_length=0
while IFS= read -r hdr; do
  hdr=$(printf '%s' "$hdr" | tr -d '\\r')
  [ -z "$hdr" ] && break
  hkey=$(printf '%s' "$hdr" | cut -d: -f1 | tr 'A-Z' 'a-z')
  if [ "$hkey" = "content-length" ]; then
    content_length=$(printf '%s' "$hdr" | cut -d: -f2- | tr -d ' ')
  fi
done

body_file="$TMPDIR/body"
: > "$body_file"
if [ "$content_length" -gt 0 ] 2>/dev/null; then
  head -c "$content_length" > "$body_file"
fi

route="\${target%%\\?*}"
query=""
case "$target" in
  *\\?*) query="\${target#*\\?}" ;;
esac

# ---- Routes ----

if [ "$method" = "GET" ] && { [ "$route" = "/" ] || [ "$route" = "/index.html" ]; }; then
  send_response "200 OK" "text/html; charset=utf-8" "$APP/index.html"
  exit 0
fi

if [ "$method" = "GET" ] && [ "$route" = "/manifest.webmanifest" ]; then
  send_response "200 OK" "application/manifest+json; charset=utf-8" "$APP/manifest.webmanifest"
  exit 0
fi

if [ "$method" = "GET" ] && [ "$route" = "/sw.js" ]; then
  send_response "200 OK" "application/javascript; charset=utf-8" "$APP/sw.js"
  exit 0
fi

if [ "$method" = "GET" ] && [ "$route" = "/icon.svg" ]; then
  send_response "200 OK" "image/svg+xml" "$APP/icon.svg"
  exit 0
fi

if [ "$method" = "GET" ] && [ "$route" = "/icon-192.png" ]; then
  send_response "200 OK" "image/png" "$APP/icon-192.png"
  exit 0
fi

if [ "$method" = "GET" ] && [ "$route" = "/icon-512.png" ]; then
  send_response "200 OK" "image/png" "$APP/icon-512.png"
  exit 0
fi

if [ "$method" = "GET" ] && [ "$route" = "/api/info" ]; then
  k=$(json_escape "$(uname -sr)")
  m=$(json_escape "$(uname -m)")
  h=$(json_escape "$(hostname 2>/dev/null || echo unkernel)")
  u=$(json_escape "$(whoami 2>/dev/null || echo user)")
  up=$(json_escape "$(cut -d' ' -f1 /proc/uptime 2>/dev/null || echo 0)")
  send_json "200 OK" "{\\"kernel\\":\\"$k\\",\\"arch\\":\\"$m\\",\\"hostname\\":\\"$h\\",\\"user\\":\\"$u\\",\\"workdir\\":\\"/work\\",\\"pid\\":$$,\\"uptimeSec\\":\\"$up\\"}"
  exit 0
fi

if [ "$method" = "GET" ] && [ "$route" = "/api/notes" ]; then
  out="$TMPDIR/notes.json"
  printf '[' > "$out"
  first=1
  if [ -d "$WORK" ]; then
    list_file="$TMPDIR/list.txt"
    (cd "$WORK" && find . \\( -name .git -o -name node_modules -o -name dist \\) -prune -o -type f -name '*.md' -print 2>/dev/null | sed 's|^\\./||' | sort) > "$list_file"
    while IFS= read -r rel; do
      [ -z "$rel" ] && continue
      full="$WORK/$rel"
      [ -f "$full" ] || continue
      sz=$(wc -c < "$full" 2>/dev/null | tr -d ' ')
      [ -z "$sz" ] && sz=0
      mt=$(stat -c %Y "$full" 2>/dev/null || echo 0)
      first_line=$(awk 'NF { print; exit }' "$full" 2>/dev/null | sed 's/^#[#]*[[:space:]]*//' | cut -c1-80)
      [ -z "$first_line" ] && first_line=$(basename "$rel")
      ep=$(json_escape "$rel")
      en=$(json_escape "$(basename "$rel")")
      et=$(json_escape "$first_line")
      if [ "$first" -eq 0 ]; then printf ',' >> "$out"; fi
      first=0
      printf '{"path":"%s","name":"%s","title":"%s","size":%s,"mtime":%s}' "$ep" "$en" "$et" "$sz" "$mt" >> "$out"
    done < "$list_file"
  fi
  printf ']' >> "$out"
  send_response "200 OK" "application/json; charset=utf-8" "$out"
  exit 0
fi

if [ "$method" = "GET" ] && [ "$route" = "/api/note" ]; then
  rel=$(get_query_param "$query" "path")
  if ! is_md_relpath "$rel"; then
    send_json "400 Bad Request" '{"error":"Invalid note path (must be a relative .md file)"}'
    exit 0
  fi
  full="$WORK/$rel"
  if [ ! -f "$full" ]; then
    send_json "404 Not Found" '{"error":"Note not found"}'
    exit 0
  fi
  send_response "200 OK" "text/plain; charset=utf-8" "$full"
  exit 0
fi

if [ "$method" = "PUT" ] && [ "$route" = "/api/note" ]; then
  rel=$(get_query_param "$query" "path")
  if ! is_md_relpath "$rel"; then
    send_json "400 Bad Request" '{"error":"Invalid note path (must be a relative .md file)"}'
    exit 0
  fi
  full="$WORK/$rel"
  parent=$(dirname "$full")
  mkdir -p "$parent" 2>/dev/null || {
    send_json "500 Internal Server Error" '{"error":"Failed to create parent directory"}'
    exit 0
  }
  cp "$body_file" "$full" 2>/dev/null || {
    send_json "500 Internal Server Error" '{"error":"Failed to write note"}'
    exit 0
  }
  sz=$(wc -c < "$full" | tr -d ' ')
  ep=$(json_escape "$rel")
  send_json "200 OK" "{\\"ok\\":true,\\"path\\":\\"$ep\\",\\"bytes\\":$sz}"
  exit 0
fi

if [ "$method" = "DELETE" ] && [ "$route" = "/api/note" ]; then
  rel=$(get_query_param "$query" "path")
  if ! is_md_relpath "$rel"; then
    send_json "400 Bad Request" '{"error":"Invalid note path (must be a relative .md file)"}'
    exit 0
  fi
  full="$WORK/$rel"
  if [ ! -e "$full" ]; then
    send_json "404 Not Found" '{"error":"Note not found"}'
    exit 0
  fi
  rm -f "$full" 2>/dev/null || {
    send_json "500 Internal Server Error" '{"error":"Failed to delete note"}'
    exit 0
  }
  ep=$(json_escape "$rel")
  send_json "200 OK" "{\\"ok\\":true,\\"deleted\\":\\"$ep\\"}"
  exit 0
fi

if [ "$method" = "POST" ] && [ "$route" = "/api/rename" ]; then
  from=$(get_query_param "$query" "from")
  to=$(get_query_param "$query" "to")
  if ! is_md_relpath "$from" || ! is_md_relpath "$to"; then
    send_json "400 Bad Request" '{"error":"Invalid path (must be relative .md files)"}'
    exit 0
  fi
  if [ ! -f "$WORK/$from" ]; then
    send_json "404 Not Found" '{"error":"Source note not found"}'
    exit 0
  fi
  if [ -e "$WORK/$to" ]; then
    send_json "409 Conflict" '{"error":"Destination note already exists"}'
    exit 0
  fi
  mkdir -p "$(dirname "$WORK/$to")" 2>/dev/null
  mv "$WORK/$from" "$WORK/$to" 2>/dev/null || {
    send_json "500 Internal Server Error" '{"error":"Failed to rename note"}'
    exit 0
  }
  ef=$(json_escape "$from")
  et=$(json_escape "$to")
  send_json "200 OK" "{\\"ok\\":true,\\"from\\":\\"$ef\\",\\"to\\":\\"$et\\"}"
  exit 0
fi

if [ "$method" = "GET" ] && [ "$route" = "/api/search" ]; then
  q=$(get_query_param "$query" "q")
  out="$TMPDIR/search.json"
  printf '[' > "$out"
  if [ -n "$q" ] && [ -d "$WORK" ]; then
    hits="$TMPDIR/hits.txt"
    (cd "$WORK" && find . \\( -name .git -o -name node_modules -o -name dist \\) -prune -o -type f -name '*.md' -print 2>/dev/null | sed 's|^\\./||' | sort | while IFS= read -r f; do
      grep -niF -m 5 -- "$q" "$f" 2>/dev/null | while IFS= read -r line; do
        printf '%s\\t%s\\n' "$f" "$line"
      done
    done) | head -n 50 > "$hits"
    first=1
    while IFS='	' read -r rel match; do
      [ -z "$rel" ] && continue
      lno=$(printf '%s' "$match" | cut -d: -f1)
      txt=$(printf '%s' "$match" | cut -d: -f2- | cut -c1-140)
      ep=$(json_escape "$rel")
      et=$(json_escape "$txt")
      if [ "$first" -eq 0 ]; then printf ',' >> "$out"; fi
      first=0
      printf '{"path":"%s","line":%s,"text":"%s"}' "$ep" "\${lno:-1}" "$et" >> "$out"
    done < "$hits"
  fi
  printf ']' >> "$out"
  send_response "200 OK" "application/json; charset=utf-8" "$out"
  exit 0
fi

send_json "404 Not Found" '{"error":"Not found"}'
`;
//# sourceMappingURL=guest-handler.js.map