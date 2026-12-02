import { LessonDO } from "./lesson-do.mjs";
import { handleGatewayFetch } from "./handler.mjs";

export { LessonDO };

export default {
  fetch: handleGatewayFetch,
};
