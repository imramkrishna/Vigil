import "./workers/injestionWorker";
import "./workers/monitorWorker";
import "./workers/investigateWorker";
import { restoreMonitoringSchedules } from "./queues";

restoreMonitoringSchedules()
  .then(() => console.log("[Monitor] Schedules restored from the database."))
  .catch((err) => console.error("[Monitor] Couldn't restore schedules:", err));
