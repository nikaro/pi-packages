# images

Custom Gondolin guest images and the image registry that distributes them.

## Layout

- `registry.json` — the image registry document
  (`{ "schema": 1, "refs": …, "builds": … }`) consumed by Gondolin when
  `GONDOLIN_IMAGE_REGISTRY_URL` points at it. Committed; it only references
  remote archives.
- `*.tar.gz` — packed image asset archives
  (`gondolin-image-<name>-<arch>.tar.gz`). Built artifacts; not committed (see
  `.gitignore`).
- `assets/` — raw `gondolin build --output` directories. Not committed.

## Building and publishing an image

```bash
# 1. Build the asset dir for each arch you support
npx @earendil-works/gondolin build --config images/build-config.json --arch aarch64 --output images/assets/myimage-aarch64
npx @earendil-works/gondolin build --config images/build-config.json --arch x86_64 --output images/assets/myimage-x86_64

# 2. Pack each asset dir into the archive the registry expects
tar -C images/assets/myimage-aarch64 -czf images/gondolin-image-myimage-latest-aarch64.tar.gz .

# 3. Record url + sha256 in registry.json under builds, and the ref under refs:
#    "refs": { "myimage:latest": { "aarch64": "<buildId>", "x86_64": "<buildId>" } }
#    (buildId comes from each asset dir's manifest.json)

# 4. Upload the tar.gz files somewhere HTTPS (release assets, S3, …) and host
#    this directory (or at least registry.json) at a stable URL.
```

## Using it

Point pi-gondolin at the hosted registry, then select the image by ref:

```json
// ~/.pi/agent/settings.json
{
  "gondolinImageRegistryUrl": "https://<host>/pi-packages/images/registry.json",
  "gondolinImage": "myimage:latest"
}
```

`PI_GONDOLIN_IMAGE_REGISTRY_URL` / `PI_GONDOLIN_IMAGE` env vars override both
per invocation. The registry URL override replaces Gondolin's builtin registry
entirely; merge upstream's `builtin-image-registry.json` into `registry.json` if
the builtin images should stay resolvable.
