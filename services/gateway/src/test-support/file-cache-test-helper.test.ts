import assert from "node:assert/strict";
import fs from "node:fs/promises";

export async function checkFileCache(base: string, name: string, diskPath: string, auth: Record<string, string>) {
  for (const route of ["content", "download"]) {
    const url = `${base}/${route}?scope=workspace&path=${name}`;
    const first = await fetch(url, { headers: auth });
    assert.equal(first.status, 200);
    assert.equal(await first.text(), await fs.readFile(diskPath, "utf8"));
    const etag = first.headers.get("etag");
    assert.ok(etag);
    const headers = { ...auth, "If-None-Match": etag };
    const hit = await fetch(url, { headers });
    assert.equal(hit.status, 304);
    assert.equal(await hit.text(), "");
    for (const response of [first, hit]) {
      assert.equal(response.headers.get("etag"), etag);
      assert.ok(response.headers.get("last-modified"));
      assert.equal(response.headers.get("cache-control"), "private, no-cache");
      assert.equal(response.headers.get("vary"), "Authorization");
      if (route === "content") {
        assert.equal(response.headers.get("x-rcodex-file-path"), name);
        assert.equal(response.headers.get("x-rcodex-file-scope"), "workspace");
      }
    }
    const updated = "更新 " + route;
    await fs.writeFile(diskPath, updated);
    const fresh = await fetch(url, { headers });
    assert.equal(fresh.status, 200);
    assert.equal(await fresh.text(), updated);
    assert.ok(fresh.headers.get("etag") && fresh.headers.get("etag") !== etag);
  }
}
