import Redis from "ioredis";
import path from "node:path";
if (!process.env.REDIS_CONNECTION_URL) {
  try {
    process.loadEnvFile(path.resolve(__dirname, "../../../../.env"));
  } catch {
    // Ignore if root .env is not present
  }
}
const connectionString =
  process.env.REDIS_CONNECTION_URL ?? "redis://localhost:6379";
  console.log("Conn String: ",connectionString)
export const redisConnection = new Redis(connectionString, {
  maxRetriesPerRequest: null,
});
