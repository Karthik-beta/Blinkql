// @vitest-environment node
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import { retryModuleLoad, streamModuleFromFetch, transferFileBuffer } from "./vite-plugin";

const require = createRequire(import.meta.url);
const worker = (name: string) =>
  readFileSync(
    require.resolve(`@duckdb/duckdb-wasm/dist/duckdb-browser-${name}.worker.js`),
    "utf8",
  );

describe("streamModuleFromFetch", () => {
  it.each(["eh", "mvp"])("compiles the %s worker's module from fetch()'s own response", (name) => {
    const source = worker(name);
    const built = streamModuleFromFetch(source);

    expect(built).not.toMatch(/new Response\(\(\w=\w\.body\)/);
    expect(built.length).toBeLessThan(source.length);
  });

  it("rewrites the copy into the response it was made from", () => {
    expect(
      streamModuleFromFetch("{return new Response((g=c.body)==null?void 0:g.pipeThrough(m),c)}"),
    ).toBe("{return c}");
  });

  it("fails the build when the worker no longer matches", () => {
    expect(() => streamModuleFromFetch("return fetch(url)")).toThrow(/found 0/);
  });
});

describe("retryModuleLoad", () => {
  const load =
    "WebAssembly.instantiateStreaming(a,e).then(l=>{t(l.instance,l.module)})}else{console.warn()";

  /** Runs the rewritten load, whose attempts to instantiate the module end as `attempts` say. */
  async function run(...attempts: Promise<object>[]) {
    const scope = {
      WebAssembly: { instantiateStreaming: vi.fn(() => attempts.shift()) },
      fetch: vi.fn(),
      setTimeout: vi.fn(),
      t: vi.fn(),
      a: "first response",
      e: "imports",
    };
    const body = `return ${retryModuleLoad(load).split("}else{")[0]}`;
    await new Function(...Object.keys(scope), body).apply(
      { mainModuleURL: "/engine.wasm" },
      Object.values(scope),
    );
    return scope;
  }
  const loaded = { instance: "instance", module: "module" };

  it.each(["eh", "mvp"])("rewrites the %s worker's load", (name) => {
    expect(retryModuleLoad(worker(name))).toContain('{cache:"no-store"}');
  });

  it("downloads the module once when that works", async () => {
    const { fetch, t } = await run(Promise.resolve(loaded));

    expect(fetch).not.toHaveBeenCalled();
    expect(t).toHaveBeenCalledExactlyOnceWith("instance", "module");
  });

  it("downloads it again past the HTTP cache when the first download fails", async () => {
    const { fetch, t, setTimeout } = await run(
      Promise.reject(new TypeError("network error")),
      Promise.resolve(loaded),
    );

    expect(fetch).toHaveBeenCalledExactlyOnceWith("/engine.wasm", { cache: "no-store" });
    expect(t).toHaveBeenCalledExactlyOnceWith("instance", "module");
    expect(setTimeout).not.toHaveBeenCalled();
  });

  it("throws outside the promise when both fail, so the page's worker gets an error event", async () => {
    const error = new TypeError("Failed to fetch");
    const { t, setTimeout } = await run(Promise.reject(new Error("first")), Promise.reject(error));

    expect(t).not.toHaveBeenCalled();
    expect(setTimeout).toHaveBeenCalledOnce();
    expect(setTimeout.mock.calls[0]?.[0]).toThrow(error);
  });

  it("fails the build when the worker no longer matches", () => {
    expect(() => retryModuleLoad("WebAssembly.instantiate(a,e)")).toThrow(/found 0/);
  });
});

describe("transferFileBuffer", () => {
  it.each(["eh", "mvp"])("transfers the file buffer in the pinned %s worker", (name) => {
    expect(transferFileBuffer(worker(name))).toMatch(
      /type:"FILE_BUFFER",data:(\w+)\},\[\1\.buffer\]/,
    );
  });

  it("fails the build if the pinned response has changed", () => {
    expect(() => transferFileBuffer('type:"FILE_BUFFER",data:bytes},[bytes.buffer]')).toThrow(
      /found 0/,
    );
  });
});
