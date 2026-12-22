CREATE UNIQUE INDEX "Comanda_uma_aberta_por_mesa_key"
ON "Comanda" ("mesaId")
WHERE "status" = 'ABERTA';