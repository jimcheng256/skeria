import assert from "node:assert/strict";
import { test } from "node:test";
import { RefreshBackoff, ViewState } from "../examples/view-state.ts";

const key = { publisher: "instance-a", view: "grid-1" };
const frame = { ...key, revision: 5, data: { cells: [1] } };

test("complete snapshots can skip revisions and replace populated state with empty values", () => {
  const state = new ViewState(7, key);
  assert.equal(state.current, undefined);
  assert.equal(state.receive(7, "broadcast", frame), "updated");
  for (const revision of [5, 4, 0])
    assert.equal(
      state.receive(7, "broadcast", { ...frame, revision, data: null }),
      "ignored",
    );
  assert.deepEqual(state.current, frame);
  let revision = 100;
  for (const data of [null, false, 0, "", [], {}]) {
    const next = { ...key, revision: revision++, data };
    assert.equal(state.receive(7, "broadcast", next), "updated");
    assert.deepEqual(state.current, next);
  }
});

test("only the latest refresh can confirm unchanged state, once", () => {
  const state = new ViewState(7, key);
  const old = state.refresh("one");
  const latest = state.refresh("two");
  assert.deepEqual(latest, { ...key, request: "two" });
  assert.equal(
    state.receive(7, "directed", { ...frame, ...old, revision: 99 }),
    "ignored",
  );
  assert.equal(state.receive(7, "broadcast", frame), "updated");
  const reply = { ...frame, ...latest };
  assert.equal(state.receive(7, "broadcast", reply), "ignored");
  assert.equal(state.receive(7, "directed", frame), "ignored");
  assert.equal(state.receive(7, "directed", reply), "confirmed");
  assert.equal(state.receive(7, "directed", reply), "ignored");
  assert.deepEqual(state.current, frame);
  const delayed = { ...frame, ...state.refresh("three") };
  assert.equal(
    state.receive(7, "broadcast", { ...frame, revision: 10 }),
    "updated",
  );
  assert.equal(state.receive(7, "directed", delayed), "ignored");
  assert.deepEqual(state.current, { ...frame, revision: 10 });
});

test("replacement and resize require explicit bindings and allow revision zero", () => {
  for (const binding of [
    { ...key, publisher: "instance-b" },
    { ...key, view: "grid-2" },
  ]) {
    const state = new ViewState(8, binding);
    const request = state.refresh("fresh");
    const first = { ...request, revision: 0, data: null };
    assert.equal(state.receive(7, "directed", first), "ignored");
    assert.equal(
      state.receive(8, "directed", { ...frame, request: "fresh" }),
      "ignored",
    );
    assert.equal(state.receive(8, "broadcast", frame), "ignored");
    assert.equal(state.current, undefined);
    assert.equal(state.receive(8, "directed", first), "updated");
    assert.deepEqual(state.current, first);
  }
});

test("invalid envelopes cannot consume a pending refresh", () => {
  const state = new ViewState(7, key);
  assert.throws(() => new ViewState(0, key), RangeError);
  assert.throws(() => state.refresh(""), RangeError);
  const reply = { ...frame, ...state.refresh("valid") };
  for (const value of [
    null,
    [],
    {},
    { ...key, revision: 1, request: "valid" },
    { ...reply, request: 3 },
    ...[-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "2"].map(
      (revision) => ({ ...reply, revision }),
    ),
  ]) {
    assert.equal(state.receive(7, "directed", value), "ignored");
  }
  assert.equal(state.receive(7, "directed", reply), "updated");
});

test("refresh retries are capped and reset after success", () => {
  const retry = new RefreshBackoff();
  assert.deepEqual(
    Array.from({ length: 8 }, () => retry.next()),
    [250, 500, 1000, 2000, 4000, 5000, 5000, 5000],
  );
  retry.reset();
  assert.equal(retry.next(), 250);
});
