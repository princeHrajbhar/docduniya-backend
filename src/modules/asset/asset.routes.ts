import { Router } from "express";

import type { NextFunction, Response } from "express";

import { protect, requirePermission, type AuthRequest } from "../../middlewares/auth.middleware.js";
import { AppError, ErrorCode } from "../../errors/AppError.js";
import { uploadLimiter } from "../../middlewares/rateLimiter.middleware.js";
import { PERMISSIONS } from "../access-control/permission.constants.js";

import {
  uploadMiddleware,
} from "../../middlewares/assetUpload.middleware.js";

import {
  createAsset,
  deleteAsset,
  deleteAssets,
  getAssetById,
  getAssetBySlug,
  listAssets,
  replaceAssetFile,
  updateAsset,
} from "./asset.controller.js";

const router = Router();

/**
 * Users with assets.manage may browse and upload media; the same permission
 * is required to change or delete library files.
 */
const CONTENT_UPLOAD_PERMISSIONS = [
  PERMISSIONS.ASSETS_MANAGE,
];

function allowContentEditors(req: AuthRequest, _res: Response, next: NextFunction): void {
  const user = req.user;
  const allowed =
    user?.role === "super-admin" ||
    CONTENT_UPLOAD_PERMISSIONS.some((permission) => user?.permissions.includes(permission));

  next(allowed ? undefined : new AppError("Insufficient permissions", 403, ErrorCode.FORBIDDEN));
}

const manageAssets = requirePermission(PERMISSIONS.ASSETS_MANAGE);

router.use(protect);

router.post(
  "/",
  allowContentEditors,
  uploadLimiter,
  uploadMiddleware.single("file"),
  createAsset
);

router.get("/", allowContentEditors, listAssets);

// Static paths must be registered before "/:id".
router.get("/slug/:slug", allowContentEditors, getAssetBySlug);

router.delete("/bulk", manageAssets, deleteAssets);

router.get("/:id", allowContentEditors, getAssetById);

router.patch("/:id", manageAssets, updateAsset);

router.put(
  "/:id/file",
  manageAssets,
  uploadLimiter,
  uploadMiddleware.single("file"),
  replaceAssetFile
);

router.delete("/:id", manageAssets, deleteAsset);

export default router;
