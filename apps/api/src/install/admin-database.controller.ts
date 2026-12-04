import { Body, Controller, Get, HttpCode, Inject, Post, Put, Req } from '@nestjs/common';
import {
  databaseReplicaEnabledSchema,
  databaseReplicaSettingsSchema,
  databaseSettingsSchema,
} from '@ordler/shared';
import type { AppContext } from '../app-context.js';
import { APP_CONTEXT, parseBody, type OrdlerRequest } from '../http/http.js';
import { RequirePermission } from '../rbac/permission.guard.js';

/** Admin → Database: admins see the connection, only Owners change it (SPEC §4.2, §16.3). */
@Controller('admin/database')
export class AdminDatabaseController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  @RequirePermission('org.manage')
  @Get()
  view() {
    return this.ctx.database.view();
  }

  @RequirePermission('instance.manage')
  @Put()
  update(@Body() body: unknown, @Req() request: OrdlerRequest) {
    const input = parseBody(databaseSettingsSchema, body);
    return this.ctx.database.update(input, { type: 'member', id: request.member!.id });
  }

  /** Read replica (ADR 0021): admins see it and its lag, only Owners change it. */
  @RequirePermission('org.manage')
  @Get('replica')
  replica() {
    return this.ctx.replica.view();
  }

  @RequirePermission('instance.manage')
  @HttpCode(200)
  @Post('replica/test')
  testReplica(@Body() body: unknown) {
    return this.ctx.replica.test(parseBody(databaseReplicaSettingsSchema, body));
  }

  @RequirePermission('instance.manage')
  @Put('replica')
  updateReplica(@Body() body: unknown, @Req() request: OrdlerRequest) {
    const input = parseBody(databaseReplicaSettingsSchema, body);
    return this.ctx.replica.save(input, { type: 'member', id: request.member!.id });
  }

  @RequirePermission('instance.manage')
  @Put('replica/enabled')
  enableReplica(@Body() body: unknown, @Req() request: OrdlerRequest) {
    const { enabled } = parseBody(databaseReplicaEnabledSchema, body);
    return this.ctx.replica.setEnabled(enabled, { type: 'member', id: request.member!.id });
  }
}
