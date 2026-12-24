import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import { nestBootstrapSource } from "../../templates/project.js";

it.each(["esm", "cjs"] as const)(
  "executes the generated %s bootstrap and propagates failures through scoped cleanup",
  async (moduleFormat) => {
    const source = nestBootstrapSource({ language: "javascript", moduleFormat });
    // Execute the generated body with a deterministic application boundary; real Nest failures
    // are separately covered by the Nest integration suite.
    const body = source.slice(source.indexOf("async function bootstrap()"));
    const root = await mkdtemp(join(tmpdir(), "duraxis-bootstrap-template-"));
    try {
      const path = join(root, "main.cjs");
      await writeFile(
        path,
        `const assert=require('node:assert/strict');
      const calls=[];const AppModule={};
      const NestFactory={async create(module,options){assert.equal(module,AppModule);assert.equal(options.abortOnError,false);calls.push('create');return {enableShutdownHooks(){calls.push('hooks')},async listen(port){assert.equal(port,3000);calls.push('listen');throw new Error('listen failed')}}}};
      async function withDuraxisBootstrap(callback){try{return await callback()}finally{calls.push('cleanup')}}
      process.on('exit',()=>assert.deepEqual(calls,['create','hooks','listen','cleanup']));
      ${body}`,
      );
      await expect(promisify(execFile)(process.execPath, [path])).rejects.toMatchObject({
        code: 1,
        stderr: "listen failed\n",
      });
      const compiled = ts.transpileModule(
        nestBootstrapSource({ language: "typescript", moduleFormat }),
        {
          reportDiagnostics: true,
          compilerOptions: { module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2023 },
        },
      );
      expect(
        compiled.diagnostics?.filter((d) => d.category === ts.DiagnosticCategory.Error),
      ).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
