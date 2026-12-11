-- Emailed reports: who gets each one, and which days were sent.
CREATE TABLE "email_report_recipients" (
    "report" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "email_report_recipients_pkey" PRIMARY KEY ("report","email")
);
ALTER TABLE "email_report_recipients" ADD CONSTRAINT "email_report_recipients_email_fkey"
    FOREIGN KEY ("email") REFERENCES "allowed_users"("email") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "email_report_sends" (
    "report" TEXT NOT NULL,
    "for_date" DATE NOT NULL,
    "sent_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recipients" INTEGER NOT NULL,
    "rows" INTEGER NOT NULL,
    "error" TEXT,
    CONSTRAINT "email_report_sends_pkey" PRIMARY KEY ("report","for_date")
);
