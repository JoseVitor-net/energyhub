import {useState} from 'react';
import {useNavigate, useParams} from 'react-router-dom';
import {VStack, HStack} from '@astryxdesign/core/Layout';
import {Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {TextInput} from '@astryxdesign/core/TextInput';
import {Selector} from '@astryxdesign/core/Selector';
import {addDevice, updateDevice, useEnergyStore} from '../lib/store';
import {DEVICE_CATEGORIES, INTEGRATION_SOURCES} from '../lib/types';
import type {TelemetrySource} from '../lib/types';
import {PageFrame, PageHeader} from '../components/widgets';

/**
 * Device create/edit form — frame adapted from the Astryx `contact-form`
 * template (single-column form, full-width submit), fields per spec §6.
 * Electrical fields are optional by design.
 */
export default function DeviceFormPage() {
  const {id} = useParams();
  const navigate = useNavigate();
  const {devices} = useEnergyStore();
  const existing = id ? devices.find(d => d.id === id) : undefined;
  const isEdit = Boolean(existing);

  const [name, setName] = useState(existing?.name ?? '');
  const [manufacturer, setManufacturer] = useState(existing?.manufacturer ?? '');
  const [model, setModel] = useState(existing?.model ?? '');
  const [category, setCategory] = useState(existing?.category ?? '');
  const [externalId, setExternalId] = useState(existing?.externalId ?? '');
  const [protocol, setProtocol] = useState(existing?.protocol ?? '');
  const [source, setSource] = useState(existing?.source ?? 'manual');
  const [nameError, setNameError] = useState<string | undefined>(undefined);

  if (id && !existing) {
    return (
      <PageFrame>
        <PageHeader title="Equipamento não encontrado" />
        <Button label="Voltar para equipamentos" variant="secondary" onClick={() => navigate('/equipamentos')} />
      </PageFrame>
    );
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setNameError('Informe o nome do equipamento.');
      return;
    }
    const payload = {
      name: name.trim(),
      manufacturer: manufacturer.trim(),
      model: model.trim(),
      category: category || 'Outros',
      externalId:
        externalId.trim() || `DEV-${Math.floor(Math.random() * 9000 + 1000).toString()}`,
      protocol: protocol.trim() || 'Manual',
      source: (source || 'manual') as TelemetrySource,
    };
    if (existing) {
      updateDevice(existing.id, payload);
      navigate(`/equipamentos/${existing.id}`);
    } else {
      const created = addDevice(payload);
      navigate(`/equipamentos/${created.id}`);
    }
  };

  return (
    <PageFrame>
      <PageHeader
        title={isEdit ? 'Editar equipamento' : 'Novo equipamento'}
        description="Cadastro manual. Campos elétricos são opcionais e podem ser informados depois pelas integrações."
      />
      <form onSubmit={handleSubmit}>
        <VStack gap={4}>
          <TextInput
            label="Nome"
            placeholder="Ex.: Ar-condicionado da sala"
            value={name}
            onChange={value => {
              setName(value);
              setNameError(undefined);
            }}
            isRequired
            status={nameError ? {type: 'error', message: nameError} : undefined}
            width="100%"
          />
          <HStack gap={4}>
            <TextInput
              label="Fabricante"
              placeholder="Ex.: Philco"
              value={manufacturer}
              onChange={setManufacturer}
              isOptional
              width="100%"
            />
            <TextInput
              label="Modelo"
              placeholder="Ex.: PAC12000"
              value={model}
              onChange={setModel}
              isOptional
              width="100%"
            />
          </HStack>
          <HStack gap={4}>
            <Selector
              label="Categoria"
              options={DEVICE_CATEGORIES}
              value={category || undefined}
              onChange={v => setCategory(v ?? '')}
              placeholder="Selecione…"
              width="100%"
            />
            <TextInput
              label="Identificador"
              placeholder="Ex.: SIM-001 ou MAC/serial"
              value={externalId}
              onChange={setExternalId}
              isOptional
              description="Identificador único no fabricante/protocolo. Gerado se vazio."
              width="100%"
            />
          </HStack>
          <HStack gap={4}>
            <TextInput
              label="Protocolo"
              placeholder="Ex.: Wi-Fi, Zigbee, MQTT"
              value={protocol}
              onChange={setProtocol}
              isOptional
              width="100%"
            />
            <Selector
              label="Fonte dos dados"
              options={INTEGRATION_SOURCES.map(s => ({value: s.value, label: s.label}))}
              value={source}
              onChange={v => setSource((v ?? 'manual') as TelemetrySource)}
              width="100%"
            />
          </HStack>
          <Text type="supporting" color="secondary">
            Nesta fase apenas Simulador, Manual e API REST produzem dados. As
            demais fontes aparecem como contrato pronto para conectores futuros.
          </Text>
          <HStack gap={2}>
            <Button label={isEdit ? 'Salvar alterações' : 'Cadastrar equipamento'} variant="primary" type="submit" />
            <Button
              label="Cancelar"
              variant="secondary"
              onClick={() => navigate(existing ? `/equipamentos/${existing.id}` : '/equipamentos')}
            />
          </HStack>
        </VStack>
      </form>
    </PageFrame>
  );
}
