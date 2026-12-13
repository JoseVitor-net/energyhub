import {useEffect, useRef} from 'react';
import {Navigate, Route, Routes, useLocation, useNavigate} from 'react-router-dom';
import {AppShell} from '@astryxdesign/core/AppShell';
import {SideNav, SideNavHeading, SideNavItem, SideNavSection} from '@astryxdesign/core/SideNav';
import {TopNav} from '@astryxdesign/core/TopNav';
import {VStack, HStack} from '@astryxdesign/core/Layout';
import {Text} from '@astryxdesign/core/Text';
import {Badge} from '@astryxdesign/core/Badge';
import {Button} from '@astryxdesign/core/Button';
import {Icon} from '@astryxdesign/core/Icon';
import {StatusDot} from '@astryxdesign/core/StatusDot';
import {
  BoltIcon,
  ClockIcon,
  Cog6ToothIcon,
  CpuChipIcon,
  DocumentChartBarIcon,
  HomeIcon,
  UserIcon,
} from '@heroicons/react/24/outline';
import OverviewPage from './pages/dashboard';
import MonitoringPage from './pages/monitoring';
import DevicesPage from './pages/devices';
import DeviceFormPage from './pages/device-form';
import DeviceDetailPage from './pages/device-detail';
import HistoryPage from './pages/history';
import ReportsPage from './pages/reports';
import SettingsPage from './pages/settings';
import LoginPage from './pages/login';
import {addSamples, getState, tickSimulator, useEnergyStore} from './lib/store';
import {apiHealth, subscribeApiTelemetry} from './lib/api';
import {fmtBrl} from './lib/format';

const NAV_ITEMS = [
  {path: '/', label: 'Overview', icon: HomeIcon},
  {path: '/monitoramento', label: 'Monitoramento energético', icon: BoltIcon},
  {path: '/equipamentos', label: 'Equipamentos', icon: CpuChipIcon},
  {path: '/historico', label: 'Histórico', icon: ClockIcon},
  {path: '/relatorios', label: 'Relatórios', icon: DocumentChartBarIcon},
  {path: '/configuracoes', label: 'Configurações', icon: Cog6ToothIcon},
];

export default function App() {
  const navigate = useNavigate();
  const location = useLocation();
  const {devices, settings} = useEnergyStore();
  const apiLiveRef = useRef(false);

  const hasSimulatorDevices = devices.some(d => d.source === 'simulator');
  const onlineCount = devices.filter(d => d.connectionStatus === 'online').length;

  // Local simulator ticker (demo mode). Paused automatically when the API
  // WebSocket feed is delivering the same devices' telemetry.
  useEffect(() => {
    if (!settings.simulatorEnabled) return;
    const timer = window.setInterval(() => {
      if (!apiLiveRef.current) tickSimulator();
    }, Math.max(1, settings.simulatorIntervalSec) * 1000);
    return () => window.clearInterval(timer);
  }, [settings.simulatorEnabled, settings.simulatorIntervalSec]);

  // API telemetry bridge: backend samples are matched to local devices by
  // externalId, so replacing the simulator with real connectors is seamless.
  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    let cancelled = false;
    (async () => {
      const ok = await apiHealth();
      if (!ok || cancelled) return;
      try {
        const off = await subscribeApiTelemetry(payload => {
          const local = getState().devices.find(
            d => d.externalId === payload.deviceExternalId,
          );
          if (!local) return;
          apiLiveRef.current = true;
          addSamples([
            {
              id: `${local.id}@${payload.timestamp}@${payload.source ?? 'rest'}`,
              deviceId: local.id,
              timestamp: payload.timestamp,
              watts: payload.watts,
              voltageV: payload.voltageV ?? null,
              currentA: payload.currentA ?? null,
              cumulativeKwh: payload.cumulativeKwh ?? null,
              source: payload.source ?? 'rest',
              externalId: payload.externalId ?? local.externalId,
            },
          ]);
        });
        if (cancelled) off();
        else unsubscribe = off;
      } catch {
        // API feed unavailable — local simulator keeps running.
      }
    })();
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);

  const isSelected = (path: string) =>
    path === '/'
      ? location.pathname === '/'
      : location.pathname.startsWith(path);

  return (
    <AppShell
      sideNav={
        <SideNav
          header={
            <SideNavHeading
              superheading="DARK ENERGY INTELLIGENCE"
              heading="ENERGYHUB"
              icon={<Icon icon={BoltIcon} size="md" color="accent" />}
              headingHref="/"
            />
          }
          footer={
            <VStack gap={1}>
              <HStack gap={2} vAlign="center">
                <StatusDot
                  variant={onlineCount > 0 ? 'success' : 'neutral'}
                  label={`${onlineCount} equipamentos online`}
                  isPulsing={onlineCount > 0}
                />
                <Text type="supporting" color="secondary">
                  {onlineCount}/{devices.length} online · {fmtBrl(settings.tariffBrlPerKwh)}/kWh
                </Text>
              </HStack>
              <Text type="supporting" color="secondary">
                {settings.simulatorEnabled
                  ? 'Simulador ativo — dados de demonstração'
                  : 'Simulador desligado'}
              </Text>
            </VStack>
          }
        >
          <SideNavSection title="Monitoramento" isHeaderHidden>
            {NAV_ITEMS.map(item => (
              <SideNavItem
                key={item.path}
                label={item.label}
                icon={<Icon icon={item.icon} size="sm" />}
                isSelected={isSelected(item.path)}
                onClick={() => navigate(item.path)}
                endContent={
                  item.path === '/equipamentos' ? (
                    <Badge label={String(devices.length)} variant="neutral" />
                  ) : undefined
                }
              />
            ))}
          </SideNavSection>
        </SideNav>
      }
      topNav={
        <TopNav
          endContent={
            <HStack gap={3} vAlign="center">
              {hasSimulatorDevices && settings.simulatorEnabled ? (
                <Badge label="SIMULADO" variant="cyan" />
              ) : null}
              <Text type="supporting" color="secondary">
                {settings.simulatorEnabled
                  ? `Tempo real · ${settings.simulatorIntervalSec}s`
                  : 'Tempo real pausado'}
              </Text>
              <Button
                label="Conta"
                variant="ghost"
                size="sm"
                icon={<Icon icon={UserIcon} size="sm" />}
                onClick={() => navigate('/login')}
              />
            </HStack>
          }
        />
      }
    >
      <Routes>
        <Route path="/" element={<OverviewPage />} />
        <Route path="/monitoramento" element={<MonitoringPage />} />
        <Route path="/equipamentos" element={<DevicesPage />} />
        <Route path="/equipamentos/novo" element={<DeviceFormPage />} />
        <Route path="/equipamentos/:id" element={<DeviceDetailPage />} />
        <Route path="/equipamentos/:id/editar" element={<DeviceFormPage />} />
        <Route path="/historico" element={<HistoryPage />} />
        <Route path="/relatorios" element={<ReportsPage />} />
        <Route path="/configuracoes" element={<SettingsPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AppShell>
  );
}
