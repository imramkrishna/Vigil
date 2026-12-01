import { Router } from "express";
import {
  createIncidentController,
  getIncidentByIdController,
  listIncidentsController,
  updateIncidentStatusController,
} from "../controllers";
import { requireAuth, requireRole } from "../middleware/require-auth";

export const incidentsRouter = Router();

incidentsRouter.get("/", requireAuth, listIncidentsController);
incidentsRouter.get("/:id", requireAuth, getIncidentByIdController);
incidentsRouter.patch(
  "/:id",
  requireAuth,
  requireRole("admin", "lead", "responder"),
  updateIncidentStatusController
);
incidentsRouter.post(
  "/",
  requireAuth,
  requireRole("admin", "lead", "responder"),
  createIncidentController
);
