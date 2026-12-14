import express from "express";
import { LocationController } from "./location.controller";

const router = express.Router();

// Public: Country -> City list for sign-up and profile forms
router.get("/cities", LocationController.getCities);

export const LocationRoutes = router;
