import { useEffect, useState } from "react";
import { Box, FormControl, FormHelperText, FormLabel, InputAdornment, MenuItem, Stack, TextField, ToggleButton, ToggleButtonGroup } from "@mui/material";
import { DatePicker } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { ADA, type Asset } from "../domain/types";
import { parseAmount } from "../lib/amounts";
import { checkAddress } from "../lib/address";
import { isHex, utf8ToHex } from "../lib/hex";
import { config } from "../config/env";

/** Amount input: exact decimal parsing, the asset ticker as adornment. */
export function AmountField({ label, value, onChange, asset, error, helper, required = true, id }: {
  label: string; value: string; onChange: (v: string) => void; asset: Asset; error?: string | null; helper?: string; required?: boolean; id?: string;
}) {
  return (
    <TextField
      id={id}
      label={label}
      value={value}
      required={required}
      onChange={(e) => onChange(e.target.value.slice(0, 32))}
      error={!!error}
      helperText={error ?? helper}
      slotProps={{
        htmlInput: { inputMode: "decimal", autoComplete: "off", className: "ss-mono", spellCheck: false },
        input: { endAdornment: <InputAdornment position="end">{asset.ticker}</InputAdornment> },
      }}
    />
  );
}

export const amountError = (raw: string, asset: Asset, touched: boolean) => {
  if (!touched && raw === "") return null;
  const r = parseAmount(raw, asset.decimals);
  return r.ok ? null : r.error;
};

/** Address input validated for network and key type as you type. */
export function AddressField({ label, value, onChange, helper, touched, requireKey = true }: {
  label: string; value: string; onChange: (v: string) => void; helper?: string; touched: boolean; requireKey?: boolean;
}) {
  const chk = value.trim() || touched ? checkAddress(value, config.network, { requireKey }) : null;
  const err = chk && !chk.ok ? chk.error : null;
  return (
    <TextField
      label={label}
      value={value}
      required
      onChange={(e) => onChange(e.target.value.trim().slice(0, 140))}
      error={!!err}
      helperText={err ?? helper}
      placeholder={config.network === "mainnet" ? "addr1…" : "addr_test1…"}
      slotProps={{ htmlInput: { className: "ss-mono", spellCheck: false, autoComplete: "off", style: { fontSize: ".88rem" } } }}
    />
  );
}

/** Date and time, using Ant Design's picker (richer than MUI core offers). */
export function DateTimeField({ label, value, onChange, error, helper, min, optional }: {
  label: string; value: number | null; onChange: (v: number | null) => void; error?: string | null; helper?: string; min?: number; optional?: boolean;
}) {
  return (
    <FormControl error={!!error} fullWidth>
      <FormLabel sx={{ fontSize: ".82rem", fontWeight: 600, mb: 0.75, color: "text.secondary" }}>
        {label}{optional ? " (optional)" : ""}
      </FormLabel>
      <DatePicker
        showTime={{ format: "HH:mm" }}
        format="D MMM YYYY, HH:mm"
        value={value === null ? null : dayjs(value)}
        onChange={(d: Dayjs | null) => onChange(d ? d.valueOf() : null)}
        disabledDate={min ? (d) => d.endOf("day").valueOf() < min : undefined}
        status={error ? "error" : undefined}
        allowClear={!!optional}
        getPopupContainer={(el) => el.parentElement ?? document.body}
        aria-label={label}
      />
      <FormHelperText>{error ?? helper ?? " "}</FormHelperText>
    </FormControl>
  );
}

/** ADA or a native token (policy id + asset name). */
export function AssetField({ value, onChange }: { value: Asset; onChange: (a: Asset) => void }) {
  const [kind, setKind] = useState<"ada" | "token">(value.policyId ? "token" : "ada");
  const [policy, setPolicy] = useState(value.policyId);
  const [name, setName] = useState(value.ticker === "ADA" ? "" : value.ticker);
  const [decimals, setDecimals] = useState(value.decimals === 6 && !value.policyId ? 0 : value.decimals);

  useEffect(() => {
    if (kind === "ada") onChange(ADA);
    else onChange({ policyId: policy.toLowerCase(), assetName: name ? utf8ToHex(name) : "", ticker: name || "TOKEN", decimals });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, policy, name, decimals]);

  const policyErr = kind === "token" && policy !== "" && !isHex(policy, 28) ? "A policy id is 56 hex characters" : null;
  const nameErr = kind === "token" && new TextEncoder().encode(name).length > 32 ? "Asset names are at most 32 bytes" : null;

  return (
    <Box>
      <FormLabel sx={{ fontSize: ".82rem", fontWeight: 600, color: "text.secondary", display: "block", mb: 0.75 }}>Asset</FormLabel>
      <ToggleButtonGroup exclusive size="small" value={kind} onChange={(_, v) => v && setKind(v)} aria-label="Asset">
        <ToggleButton value="ada" sx={{ px: 2, fontWeight: 650 }}>ADA</ToggleButton>
        <ToggleButton value="token" sx={{ px: 2, fontWeight: 650 }}>Native token</ToggleButton>
      </ToggleButtonGroup>
      {kind === "token" && (
        <Stack direction={{ xs: "column", sm: "row" }} spacing={2} sx={{ mt: 2 }}>
          <TextField label="Policy id" value={policy} onChange={(e) => setPolicy(e.target.value.trim().slice(0, 56))} error={!!policyErr} helperText={policyErr ?? " "} slotProps={{ htmlInput: { className: "ss-mono", spellCheck: false } }} sx={{ flex: 2 }} />
          <TextField label="Asset name" value={name} onChange={(e) => setName(e.target.value.slice(0, 32))} error={!!nameErr} helperText={nameErr ?? "As text, e.g. LUMEN"} sx={{ flex: 1 }} />
          <TextField select label="Decimals" value={decimals} onChange={(e) => setDecimals(Number(e.target.value))} sx={{ width: { sm: 120 } }} helperText=" ">
            {[0, 2, 4, 6, 8].map((d) => <MenuItem key={d} value={d}>{d}</MenuItem>)}
          </TextField>
        </Stack>
      )}
    </Box>
  );
}

export const assetValid = (a: Asset) => a.policyId === "" || (isHex(a.policyId, 28) && a.assetName.length <= 64);
