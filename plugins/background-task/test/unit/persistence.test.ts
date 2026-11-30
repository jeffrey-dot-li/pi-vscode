import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { TaskStore } from "../../extensions/persistence.js";
import type { TaskMeta } from "../../extensions/types.js";

test("task metadata is stored atomically with private permissions", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-bg-store-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const instanceId = "instance_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const taskId = "bg_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const store = new TaskStore(cwd, instanceId);
  await store.initialize();
  await assert.rejects(() => stat(store.instanceRoot), { code: "ENOENT" });
  const meta: TaskMeta = {
    schemaVersion: 1,
    taskId,
    ownerInstanceId: instanceId,
    sessionName: `pi-${taskId}`,
    socketName: "pi-bg-test",
    name: "test",
    command: "true",
    cwd,
    shell: "/bin/sh",
    status: "starting",
    createdAt: new Date().toISOString(),
    notifyOnCompletion: true,
  };
  const paths = await store.createTask(meta);
  assert.deepEqual(await store.readMeta(paths), meta);
  assert.equal((await stat(paths.meta)).mode & 0o777, 0o600);
  assert.equal((await stat(paths.dir)).mode & 0o777, 0o700);
  assert.equal(await readFile(paths.log, "utf8"), "");
  assert.equal((await store.listAllTaskRefs())[0]?.taskId, taskId);
  await store.removeTask(taskId);
  await assert.rejects(() => stat(store.instanceRoot), { code: "ENOENT" });
});

test("concurrent metadata updates are serialized: none are lost and none collide on the temp file", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-bg-store-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const instanceId = "instance_cccccccccccccccccccccccccccccccc";
  const taskId = "bg_dddddddddddddddddddddddddddddddd";
  const store = new TaskStore(cwd, instanceId);
  await store.initialize();
  const paths = await store.createTask({
    schemaVersion: 1,
    taskId,
    ownerInstanceId: instanceId,
    sessionName: `pi-${taskId}`,
    socketName: "pi-bg-test",
    name: "0",
    command: "true",
    cwd,
    shell: "/bin/sh",
    status: "starting",
    createdAt: new Date().toISOString(),
    notifyOnCompletion: true,
  });
  // Before the fix these raced: same-millisecond temp names hit EEXIST (an unhandled
  // rejection that killed Pi) and read-modify-write cycles overwrote each other.
  await Promise.all(
    Array.from({ length: 50 }, () => store.updateMeta(paths, (meta) => ({ ...meta, name: String(Number(meta.name) + 1) }))),
  );
  assert.equal((await store.readMeta(paths))?.name, "50");
});
