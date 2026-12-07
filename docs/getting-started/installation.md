<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Install Duraxis

Requires Node.js 24.15.0 or newer. Repository development uses the Node version in `.node-version` and pnpm from the root `packageManager` declaration. Applications can use npm, pnpm or Yarn; Bun is supported as a package manager, not as the database runtime.

```bash
npm install @duraxis/core @duraxis/storage-memory
# Add ORM for entity mapping:
npm install @duraxis/orm
# Add NestJS integration to a Nest application:
npm install @duraxis/nestjs reflect-metadata rxjs
```

NestJS peers support aligned majors 10, 11 and 12. Install `@nestjs/common` and `@nestjs/core` through your Nest application's normal dependency setup. Do not assign one version number to every Duraxis package; their dependency ranges are independently maintained.

For the complete examples, save this `tsconfig.json` and use a package with `"type": "module"`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "types": ["node"],
    "experimentalDecorators": true,
    "emitDecoratorMetadata": true,
    "useDefineForClassFields": false,
    "outDir": "dist",
    "rootDir": "src"
  },
  "include": ["src/**/*.ts"]
}
```

Compile with TypeScript and run the emitted JavaScript with Node. Decorators require compilation; Node's type stripping is not a replacement for decorator emission. Pin the chosen package versions in the application lockfile.
