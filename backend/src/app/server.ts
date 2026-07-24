import { env } from "../config/env";
import { logger } from "../observability/logger";
import { createApp } from "./app";

async function bootstrap(): Promise<void> {
  const app = createApp();

  app.listen(env.PORT, () => {
    logger.info({ port: env.PORT }, "Backend server listening");
  });
}

void bootstrap();