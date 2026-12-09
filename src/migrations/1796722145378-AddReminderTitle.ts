import type { MigrationInterface, QueryRunner } from "typeorm";

export class AddReminderTitle1796722145378 implements MigrationInterface {
  name = "AddReminderTitle1796722145378";
  transaction = true;

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "reminders" ADD COLUMN "title" VARCHAR(255)`);
    await queryRunner.query(`UPDATE "reminders" AS reminder
      SET "title" = COALESCE(
        (SELECT task."title" FROM "tasks" AS task WHERE task."id" = reminder."task_id"),
        'Personal reminder'
      )`);
    await queryRunner.query(`ALTER TABLE "reminders" ALTER COLUMN "title" SET DEFAULT 'Reminder'`);
    await queryRunner.query(`ALTER TABLE "reminders" ALTER COLUMN "title" SET NOT NULL`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "reminders" DROP COLUMN "title"`);
  }
}
