import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { withDuraxisBootstrap } from "@duraxis/nestjs";
import { ApplicationModule } from "./nestjs-http-app/app.module.js";

async function bootstrap() {
  const port = Number(process.env.PORT ?? "3000");
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error("PORT must be an integer from 0 through 65535");
  await withDuraxisBootstrap(async () => {
    const app = await NestFactory.create(ApplicationModule, { abortOnError: false });
    app.enableShutdownHooks();
    await app.listen(port, "127.0.0.1");
    console.log(`Listening at ${await app.getUrl()}`);
  });
}

bootstrap().catch((error: unknown) => {
  console.error("Application startup failed", error);
  process.exitCode = 1;
});
