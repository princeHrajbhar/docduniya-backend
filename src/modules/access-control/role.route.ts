import { Router } from 'express';
import { protect, requirePermission } from '../../middlewares/auth.middleware.js';
import { PERMISSIONS } from './permission.constants.js';
import { RoleController } from './role.controller.js';

const router = Router();
const controller = new RoleController();

router.get('/assignable', protect, requirePermission(PERMISSIONS.USERS_MANAGE), controller.assignable.bind(controller));

router.use(protect, requirePermission(PERMISSIONS.ROLES_MANAGE));
router.get('/', controller.list.bind(controller));
router.get('/permissions', controller.permissionCatalog.bind(controller));
router.post('/', controller.create.bind(controller));
router.patch('/:id', controller.update.bind(controller));
router.delete('/:id', controller.remove.bind(controller));

export default router;
