import { Router } from 'express';
import { protect, requirePermission } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { UserController } from './user.controller.js';
import {
  createUserSchema,
  updateUserSchema,
  verificationSchema,
} from './user.validator.js';
import { PERMISSIONS } from '../access-control/permission.constants.js';

const router = Router();
const userController = new UserController();

// Every route in this module is admin-only.
router.use(protect, requirePermission(PERMISSIONS.USERS_MANAGE));

router.post(
  '/',
  validate(createUserSchema),
  userController.createUser.bind(userController),
);

router.get('/', userController.getUsers.bind(userController));
router.get('/export', userController.exportUsers.bind(userController));
router.get('/lock-status/:email', userController.checkLockStatus.bind(userController));

router.patch(
  '/:id/verify',
  validate(verificationSchema),
  userController.setVerification.bind(userController),
);

router.patch('/:id/unlock', userController.unlockUser.bind(userController));
router.get('/:id/sessions', userController.getUserSessions.bind(userController));
router.delete('/:id/sessions', userController.revokeAllUserSessions.bind(userController));
router.delete('/:id/sessions/:sessionId', userController.revokeUserSession.bind(userController));
router.get('/:id', userController.getUserById.bind(userController));

// PUT is retained for compatibility; PATCH is also supported for partial updates.
router.put(
  '/:id',
  validate(updateUserSchema),
  userController.updateUser.bind(userController),
);
router.patch(
  '/:id',
  validate(updateUserSchema),
  userController.updateUser.bind(userController),
);

router.delete('/:id', userController.deleteUser.bind(userController));

export default router;
