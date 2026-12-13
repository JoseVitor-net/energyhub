import type {ReactNode} from 'react';
import {Layout, LayoutContent, VStack, HStack} from '@astryxdesign/core/Layout';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Card} from '@astryxdesign/core/Card';
import {Badge} from '@astryxdesign/core/Badge';
import {StatusDot} from '@astryxdesign/core/StatusDot';
import {Icon} from '@astryxdesign/core/Icon';
import {ArrowDownIcon, ArrowUpIcon} from '@heroicons/react/24/outline';
import type {ConnectionStatus, Device} from '../lib/types';
import {effectiveConnectionStatus} from '../lib/energy';
import {AnimatedNumber, Sparkline} from './charts';

/** Page frame kept from the Astryx dashboard template (Layout + padding 6, gap 6). */
export function PageFrame({children}: {children: ReactNode}) {
  return (
    <Layout
      height="fill"
      content={
        <LayoutContent role="main" padding={6}>
          <VStack gap={6} className="eh-enter">
            {children}
          </VStack>
        </LayoutContent>
      }
    />
  );
}

export function PageHeader({
  title,
  description,
  eyebrow,
  actions,
}: {
  title: string;
  description?: string;
  eyebrow?: string;
  actions?: ReactNode;
}) {
  return (
    <HStack hAlign="between" vAlign="start" gap={4} className="eh-page-header">
      <VStack gap={1}>
        {eyebrow ? <Text className="eh-eyebrow">{eyebrow}</Text> : null}
        <Heading level={2} accessibilityLevel={1}>
          {title}
        </Heading>
        {description ? (
          <Text type="body" color="secondary">
            {description}
          </Text>
        ) : null}
      </VStack>
      {actions ? <HStack gap={2}>{actions}</HStack> : null}
    </HStack>
  );
}

/** Headline tile — adapted from the dashboard template's MetricCard (icon + trend + sparkline). */
export function MetricCard({
  label,
  displayValue,
  numericValue,
  format,
  note,
  sparkline,
  sparkColor,
  icon,
  trendPct,
  trendLabel,
}: {
  label: string;
  displayValue?: string;
  numericValue?: number;
  format?: (v: number) => string;
  note?: string;
  sparkline?: number[];
  sparkColor?: string;
  icon?: ReactNode;
  trendPct?: number | null;
  trendLabel?: string;
}) {
  return (
    <Card elevation="low" className="eh-tile" padding={4}>
      <VStack gap={3}>
        <HStack hAlign="between" vAlign="center" gap={2}>
          <Text className="eh-eyebrow">{label}</Text>
          {icon ? <HStack className="eh-metric-icon">{icon}</HStack> : null}
        </HStack>
        <Heading level={2} accessibilityLevel={3}>
          {numericValue !== undefined && format ? (
            <AnimatedNumber value={numericValue} format={format} />
          ) : (
            displayValue
          )}
        </Heading>
        {trendPct !== undefined && trendPct !== null ? (
          <HStack gap={1} vAlign="center">
            <Icon
              icon={trendPct >= 0 ? ArrowUpIcon : ArrowDownIcon}
              size="xsm"
              color={trendPct >= 0 ? 'success' : 'error'}
            />
            <Text type="supporting" color="secondary">
              {trendPct >= 0 ? '+' : ''}
              {trendPct.toLocaleString('pt-BR', {maximumFractionDigits: 1})}%{' '}
              {trendLabel ?? ''}
            </Text>
          </HStack>
        ) : null}
        {note ? (
          <Text type="supporting" color="secondary">
            {note}
          </Text>
        ) : null}
        {sparkline && sparkline.length > 1 ? (
          <Sparkline data={sparkline} color={sparkColor} />
        ) : null}
      </VStack>
    </Card>
  );
}

export function statusVariant(status: ConnectionStatus): 'success' | 'error' | 'neutral' {
  if (status === 'online') return 'success';
  if (status === 'offline') return 'error';
  return 'neutral';
}

export function statusLabel(status: ConnectionStatus): string {
  if (status === 'online') return 'Online';
  if (status === 'offline') return 'Offline';
  return 'Desconhecido';
}

export function DeviceStatus({
  device,
  lastSeenAt,
  now,
}: {
  device: Device;
  /** Freshest sample timestamp we hold for this device (drives offline detection). */
  lastSeenAt?: string | null;
  now?: Date;
}) {
  const status = effectiveConnectionStatus(
    device.connectionStatus,
    lastSeenAt,
    (now ?? new Date()).getTime(),
  );
  return (
    <HStack gap={2} vAlign="center">
      <StatusDot
        variant={statusVariant(status)}
        label={statusLabel(status)}
        isPulsing={status === 'online'}
      />
      <Text type="body">{statusLabel(status)}</Text>
    </HStack>
  );
}

/** Badge = counts/status states only (per Astryx rules). */
export function SourceBadge({device}: {device: Device}) {
  if (device.source === 'simulator') {
    return <Badge label="SIMULADO" variant="cyan" />;
  }
  return <Badge label={device.protocol} variant="neutral" />;
}
