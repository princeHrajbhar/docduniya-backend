import { Router } from 'express';
import { protect, requirePermission } from '../../middlewares/auth.middleware.js';
import { PERMISSIONS } from '../access-control/permission.constants.js';
import { IpBlockController } from './ipBlock.controller.js';

const router = Router();
const controller = new IpBlockController();
router.use(protect, requirePermission(PERMISSIONS.SECURITY_MANAGE));
router.get('/ip-blocks', controller.list.bind(controller));
router.post('/ip-blocks', controller.create.bind(controller));
router.patch('/ip-blocks/:id', controller.update.bind(controller));
router.delete('/ip-blocks/:id', controller.remove.bind(controller));
export default router;
