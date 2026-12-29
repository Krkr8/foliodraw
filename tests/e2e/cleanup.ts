import { rm } from "node:fs/promises";

export default () => rm(process.env.FOLIODRAW_TEST_TMP!, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
