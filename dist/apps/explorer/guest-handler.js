/** File operations run inside Linux, never directly against the host filesystem. */
export const EXPLORER_GUEST_ROUTES_SH = `
safe_entry() {
  is_safe_relpath "$1" || return 1
  case "$1" in
    .|*/./*|./*|*/.|*//*) return 1 ;;
  esac
  # Do not follow symlinks, including symlinked parent directories.
  rest="$1"
  current="$WORK"
  while [ -n "$rest" ]; do
    part="\${rest%%/*}"
    current="$current/$part"
    [ ! -L "$current" ] || return 1
    case "$rest" in
      */*) rest="\${rest#*/}" ;;
      *) rest="" ;;
    esac
  done
}

file_type() {
  filename=$(printf '%s' "\${1##*/}" | tr 'A-Z' 'a-z')
  case "$filename" in
    *.png) printf 'image/png' ;;
    *.jpg|*.jpeg) printf 'image/jpeg' ;;
    *.gif) printf 'image/gif' ;;
    *.webp) printf 'image/webp' ;;
    *.bmp) printf 'image/bmp' ;;
    *.txt|*.md|*.markdown|*.json|*.js|*.ts|*.tsx|*.jsx|*.css|*.html|*.xml|*.csv|*.log|*.yaml|*.yml|*.toml|*.ini|*.sh|*.py|*.go|*.rs|*.c|*.h|*.cpp|*.sql|*.svg|.gitignore|.env|makefile|dockerfile|readme|license) printf 'text/plain; charset=utf-8' ;;
    *) printf 'application/octet-stream' ;;
  esac
}

if [ "$method" = "GET" ] && [ "$route" = "/api/files" ]; then
  rel=$(get_query_param "$query" "path")
  if [ -n "$rel" ] && ! safe_entry "$rel"; then
    send_json "400 Bad Request" '{"error":"Invalid directory path or symlink"}'
    exit 0
  fi
  dir="$WORK\${rel:+/$rel}"
  if [ ! -d "$dir" ]; then
    send_json "404 Not Found" '{"error":"Directory not found"}'
    exit 0
  fi
  out="$TMPDIR/files.json"
  printf '[' > "$out"
  first=1
  for full in "$dir"/* "$dir"/.[!.]* "$dir"/..?*; do
    [ -e "$full" ] || [ -L "$full" ] || continue
    name="\${full##*/}"
    entry="\${rel:+$rel/}$name"
    kind="unsupported"
    sz=0
    if [ -L "$full" ]; then kind="symlink"
    elif [ -d "$full" ]; then kind="dir"
    elif [ -f "$full" ]; then
      kind="file"
      sz=$(stat -c %s "$full")
    fi
    [ "$first" -eq 1 ] || printf ',' >> "$out"
    first=0
    printf '{"path":"%s","name":"%s","title":"%s","kind":"%s","size":%s}' "$(json_escape "$entry")" "$(json_escape "$name")" "$(json_escape "$name")" "$kind" "$sz" >> "$out"
  done
  printf ']' >> "$out"
  send_response "200 OK" "application/json; charset=utf-8" "$out"
  exit 0
fi

if [ "$route" = "/api/file" ] || [ "$route" = "/api/directory" ] || [ "$route" = "/api/move" ]; then
  rel=$(get_query_param "$query" "path")
  if [ "$route" = "/api/move" ]; then rel=$(get_query_param "$query" "from"); fi
  if ! safe_entry "$rel"; then
    send_json "400 Bad Request" '{"error":"Invalid path or symlink (use a relative path within this folder)"}'
    exit 0
  fi
  full="$WORK/$rel"

  if [ "$method" = "GET" ] && [ "$route" = "/api/file" ]; then
    if [ ! -f "$full" ]; then
      send_json "404 Not Found" '{"error":"File not found"}'
    else
      mime=$(file_type "$rel")
      size=$(stat -c %s "$full")
      if [ "$size" -gt 5242880 ]; then
        send_json "413 Payload Too Large" '{"error":"Preview is limited to 5 MiB. This file can still be moved, renamed or deleted."}'
      elif [ "$mime" = "application/octet-stream" ]; then
        send_json "415 Unsupported Media Type" '{"error":"No preview available for this file type. You can still move, rename or delete it."}'
      else
        send_response "200 OK" "$mime" "$full"
      fi
    fi
    exit 0
  fi

  if [ "$method" = "PUT" ] && [ "$route" = "/api/file" ]; then
    mime=$(file_type "$rel")
    if [ "$mime" != "text/plain; charset=utf-8" ]; then
      send_json "415 Unsupported Media Type" '{"error":"Only supported text files can be edited"}'
      exit 0
    fi
    if [ "$(get_query_param "$query" "create")" = "1" ] && [ -e "$full" ]; then
      send_json "409 Conflict" '{"error":"A file or folder already exists at that path"}'
      exit 0
    fi
    if [ ! -d "$(dirname "$full")" ]; then
      send_json "404 Not Found" '{"error":"Parent directory not found"}'
      exit 0
    fi
    if [ -e "$full" ] && [ ! -f "$full" ]; then
      send_json "409 Conflict" '{"error":"Path is not a regular file"}'
      exit 0
    fi
    cp "$body_file" "$full" 2>/dev/null || {
      send_json "500 Internal Server Error" '{"error":"Could not write file"}'
      exit 0
    }
    send_json "200 OK" '{"ok":true}'
    exit 0
  fi

  if [ "$method" = "POST" ] && [ "$route" = "/api/directory" ]; then
    if [ -e "$full" ]; then
      send_json "409 Conflict" '{"error":"A file or folder already exists at that path"}'
    elif mkdir "$full" 2>/dev/null; then
      send_json "200 OK" '{"ok":true}'
    else
      send_json "500 Internal Server Error" '{"error":"Could not create directory (check the parent path)"}'
    fi
    exit 0
  fi

  if [ "$method" = "POST" ] && [ "$route" = "/api/move" ]; then
    to=$(get_query_param "$query" "to")
    if ! safe_entry "$to"; then
      send_json "400 Bad Request" '{"error":"Invalid destination path or symlink"}'
    elif [ ! -e "$full" ]; then
      send_json "404 Not Found" '{"error":"Source not found"}'
    elif [ -e "$WORK/$to" ]; then
      send_json "409 Conflict" '{"error":"Destination already exists"}'
    elif [ ! -d "$(dirname "$WORK/$to")" ]; then
      send_json "404 Not Found" '{"error":"Destination folder not found"}'
    else
      case "$to/" in "$rel/"*)
        send_json "400 Bad Request" '{"error":"Cannot move a folder into itself"}'
        exit 0 ;;
      esac
      if mv "$full" "$WORK/$to" 2>/dev/null; then
        send_json "200 OK" '{"ok":true}'
      else
        send_json "500 Internal Server Error" '{"error":"Could not move entry"}'
      fi
    fi
    exit 0
  fi

  if [ "$method" = "DELETE" ] && [ "$route" = "/api/file" ]; then
    if [ ! -e "$full" ]; then
      send_json "404 Not Found" '{"error":"Entry not found"}'
    elif rm -rf "$full" 2>/dev/null; then
      send_json "200 OK" '{"ok":true}'
    else
      send_json "500 Internal Server Error" '{"error":"Could not delete entry"}'
    fi
    exit 0
  fi
  send_json "405 Method Not Allowed" '{"error":"Method not allowed"}'
  exit 0
fi

# The explorer does not expose the Notes mutation routes.
case "$route" in
  /api/note|/api/notes|/api/search|/api/rename)
    send_json "404 Not Found" '{"error":"Not found"}'
    exit 0 ;;
esac
`;
//# sourceMappingURL=guest-handler.js.map