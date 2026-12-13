-- "Mostrar o endereço" passa a ser por site, não um interruptor só pra página
-- inteira. Quem tinha desligado o geral continua sem endereço em todos.
ALTER TABLE "Domain" ADD COLUMN "statusPageShowHost" BOOLEAN NOT NULL DEFAULT true;
UPDATE "Domain" SET "statusPageShowHost" = COALESCE((SELECT "showHostnames" FROM "StatusPageSettings" WHERE "id" = 'default'), true);
ALTER TABLE "StatusPageSettings" DROP COLUMN "showHostnames";
