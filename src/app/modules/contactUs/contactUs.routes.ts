import express from "express";
import { ContactController } from "./contactUs.controller";
import auth from "../../middlewares/auth";
import { USER_ROLES } from "../../../enums/user";


const router = express.Router();

// Submit a contact message
router.post("/",auth(), ContactController.createContact);

// Get all contact messages (for admin)
// Admin dashboard "Support Messages" page is shown to these roles only
router.get(
  "/contact",
  auth(USER_ROLES.SUPER_ADMIN, USER_ROLES.ADMIN, USER_ROLES.VIEW_ADMIN),
  ContactController.getAllContacts
);

export const contactUsRoutes = router;
