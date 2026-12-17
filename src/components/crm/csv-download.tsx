"use client";

import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";

export function CsvDownload({ filename, rows, label = "Exportar CSV" }: { filename: string; rows: (string | number)[][]; label?: string }) {
  const download = () => {
    const esc = (v: string | number) => {
      const s = String(v ?? "");
      return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const csv = "\ufeff" + rows.map((r) => r.map(esc).join(";")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <Button type="button" variant="outline" onClick={download} disabled={rows.length <= 1}>
      <Download /> {label}
    </Button>
  );
}
