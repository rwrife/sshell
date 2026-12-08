# Project profile format (foundation)

This document describes the version 1 profile data model. Profile selection is
not yet available in the CLI; a follow-up change will integrate the loader and
implement command-line overrides.

A project may keep a `vesyx.json` in its working directory. It contains a
version number and a map of profile names to settings:

```json
{
  "version": 1,
  "profiles": {
    "offline": {
      "distro": "alpine",
      "cpus": 1,
      "memoryMiB": 2048,
      "netMode": "none",
      "mount": false,
      "presets": [],
      "command": ["echo", "hello"]
    }
  }
}
```

All profile settings are optional. `distro` is `alpine` or `debian`;
`cpus` and `memoryMiB` use the existing VM resource limits; `netMode` is
`full`, `local`, or `none`. `mount` is either `false` or a nonempty host path,
relative to the project directory if not absolute. `presets` is an array of
existing preset names, `forwards` is an array of existing port-forward specs,
and `command` is a nonempty array of guest command arguments. `useCache` and
`rebuildCache` are booleans. Unknown fields and unsupported versions are
rejected rather than silently ignored.

Profiles must not contain secrets. Guest commands and mounts can expose data,
and presets can forward host environment variables: review configuration and
presets from untrusted sources before use. Select secrets through the existing
CLI facilities instead of checking them into a project profile.
