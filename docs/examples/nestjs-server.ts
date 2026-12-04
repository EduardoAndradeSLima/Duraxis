import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { ApplicationModule } from "./nestjs-http-app/app.module.js";

async function bootstrap() {
  const port = Number(process.env.PORT ?? "3000");
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error("PORT must be an integer from 0 through 65535");
  const app = await NestFactory.create(ApplicationModule, { abortOnError: false });
  app.enableShutdownHooks();
  try {
    await app.listen(port, "127.0.0.1");
    console.log(`Listening at ${await app.getUrl()}`);
  } catch (error) {
    await app.close();
    throw error;
  }
}

bootstrap().catch((error: unknown) => {
  console.error("Application startup failed", error);
  process.exitCode = 1;
});
