-- CreateTable
CREATE TABLE "aba_reconciliations" (
    "tran_id" TEXT NOT NULL,
    "checked_at" TIMESTAMP(3) NOT NULL,
    "result" TEXT NOT NULL,
    "issues" TEXT[],
    "db_status" "PaymentStatus" NOT NULL,
    "aba_status" TEXT,
    "aba_amount_minor" INTEGER,
    "aba_refund_minor" INTEGER,
    "error" TEXT,

    CONSTRAINT "aba_reconciliations_pkey" PRIMARY KEY ("tran_id")
);

-- CreateIndex
CREATE INDEX "aba_reconciliations_result_checked_at_idx" ON "aba_reconciliations"("result", "checked_at");

-- AddForeignKey
ALTER TABLE "aba_reconciliations" ADD CONSTRAINT "aba_reconciliations_tran_id_fkey" FOREIGN KEY ("tran_id") REFERENCES "payments"("tran_id") ON DELETE CASCADE ON UPDATE CASCADE;
