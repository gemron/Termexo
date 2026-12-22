import { registerTranslations } from './i18n.service';

registerTranslations({
  en: {
    'setup.title': 'Set up Termexo Server over SSH',
    'setup.subtitle': 'iStoreOS / OpenWrt · ARM64 or x64 · HTTPS port 7420',
    'setup.host': 'SSH host',
    'setup.identity': 'Identity and checks',
    'setup.review': 'Confirm setup',
    'setup.edit': 'Change host',
    'setup.ip': 'Router LAN IPv4 address',
    'setup.port': 'SSH port',
    'setup.scope':
      'Use the router’s root account. We will check its SSH key before asking for a password.',
    'setup.identify': 'Check host key',
    'setup.connecting': 'Connecting…',
    'setup.known': 'SSH key matches this computer’s known_hosts',
    'setup.unknown': 'New SSH key. Compare this fingerprint on the router before continuing.',
    'setup.confirm': 'I verified this fingerprint and trust this connection.',
    'setup.password': 'SSH password for root',
    'setup.readOnly':
      'The password is used once and never saved. The next step only checks the device.',
    'setup.inspect': 'Check device',
    'setup.inspecting': 'Checking device…',
    'setup.absent': 'Not installed',
    'setup.summary.install':
      'Install in /opt/termexo, create the termexo service account and enable automatic startup on this LAN address.',
    'setup.summary.upgrade':
      'Back up the program, config and service data (excluding agents), then upgrade and restart. Connections will be interrupted.',
    'setup.summary.pair': 'Already compatible. Pair without reinstalling or restarting.',
    'setup.create': 'Create /home/proj for the termexo user',
    'setup.ready': 'The termexo user can write to /home/proj.',
    'setup.blocked':
      '/home/proj is in use or unavailable. It will be left unchanged. Choose a writable project directory after opening.',
    'setup.pairNotice':
      'Verify the HTTPS certificate over SSH, save the control token in this computer’s credential store and open the workbench. Network sharing stays off.',
    'setup.apply.install': 'Install and open',
    'setup.apply.upgrade': 'Back up, upgrade and open',
    'setup.apply.pair': 'Pair and open',
    'setup.verifying': 'Verifying the certificate and access…',
    'setup.transferring':
      'Downloading, verifying and deploying Termexo Server. Keep the desktop app open.',
    'setup.applying': 'Setting up…',
    'setup.retry': 'Check again',
    'setup.done': 'Server paired',
    'setup.error.address': 'Enter a private LAN IPv4 address and an SSH port from 1 to 65535.',
    'setup.error.connect':
      'SSH connection failed or was lost. Check the address, port and device status before retrying.',
    'setup.error.auth':
      'SSH login failed. Check the root password and that password login is enabled.',
    'setup.error.changed':
      'SSH key changed or could not be checked. Verify it on the router before updating known_hosts.',
    'setup.error.platform': 'Use root on an ARM64 or x64 OpenWrt / iStoreOS device with procd.',
    'setup.error.layout':
      'Custom or incomplete installation. Check /opt/termexo, the service account, procd and LAN binding. No automatic replacement.',
    'setup.error.tools':
      'Missing router tools. Check su, openssl, stat, sha256sum and mktemp. New installs also need useradd, groupadd, userdel and groupdel.',
    'setup.error.directory':
      'Could not create /home/proj safely. Check permissions or skip directory creation.',
    'setup.error.stopped': 'Start the existing Termexo service on the router and try again.',
    'setup.error.stale': 'The SSH session expired or the host changed. Check the device again.',
    'setup.error.busy': 'Stop active terminals and Agents on the server before upgrading.',
    'setup.error.space': 'Free at least 75 MiB in the installation volume before continuing.',
    'setup.error.locked': 'Another setup is running. Wait for it to finish and retry.',
    'setup.error.download':
      'The desktop could not download the release. Check access to GitHub and retry.',
    'setup.error.hash': 'Package verification failed. The package was rejected.',
    'setup.error.account':
      'Failed to create the service account. Check the account tools on the router.',
    'setup.error.backup': 'Backup failed. Check disk space and service data before retrying.',
    'setup.error.start': 'The service could not start. Check procd and port 7420.',
    'setup.error.stop': 'Could not stop the service. Check the router before retrying.',
    'setup.error.cert':
      'Certificate mismatch or missing certificate. Verify the HTTPS fingerprint on the device. The saved pin was not replaced.',
    'setup.error.token': 'Could not read the service account’s control token.',
    'setup.error.rollback':
      'Recovery failed. Check the backup under /opt/termexo before restarting the service.',
    'setup.error.restored':
      'Setup failed. The previous binary was restored and the service start command succeeded.',
    'setup.error.timeout': 'Setup timed out. Check the service and backup before reconnecting.',
    'setup.error.verify':
      'Deployment finished, but pairing failed. Check that HTTPS port 7420 is reachable and try pairing again.',
    'setup.error.save':
      'Pairing succeeded but local credentials could not be saved. Check this computer’s credential store.',
    'setup.error.version':
      'The installed version could not be verified. Check the existing binary.',
    'setup.error.conflict':
      'This address has duplicate or read-only entries. Resolve them before pairing.',
    'setup.error.open':
      'Close this host’s workbench and finish any Agent transfers before continuing.',
    'setup.error.desktop': 'SSH setup is only available in the desktop main window.',
    'setup.error.script':
      'Could not confirm setup. Check the remote service and any backups before retrying.',
  },
  'zh-CN': {
    'setup.title': '通过 SSH 配置 Termexo Server',
    'setup.subtitle': 'iStoreOS / OpenWrt · ARM64 或 x64 · HTTPS 端口 7420',
    'setup.host': '连接主机',
    'setup.identity': '核对与检查',
    'setup.review': '确认配置',
    'setup.edit': '更换主机',
    'setup.ip': '路由器局域网 IPv4 地址',
    'setup.port': 'SSH 端口',
    'setup.scope': '使用路由器的 root 账号。先检查 SSH 主机密钥，再输入密码。',
    'setup.identify': '检查主机密钥',
    'setup.connecting': '正在连接…',
    'setup.known': 'SSH 主机密钥与本机 known_hosts 一致',
    'setup.unknown': '首次连接，请在路由器上核对 SSH 指纹。',
    'setup.confirm': '我已核对指纹，信任本次连接',
    'setup.password': 'root 的 SSH 密码',
    'setup.readOnly': '密码仅用于本次登录，不会保存。下一步只读取设备信息。',
    'setup.inspect': '检查设备',
    'setup.inspecting': '正在检查设备…',
    'setup.absent': '未安装',
    'setup.summary.install':
      '安装到 /opt/termexo，创建 termexo 服务账号，在此局域网地址启动服务并设为开机自启。',
    'setup.summary.upgrade':
      '先备份程序、配置和服务数据（不含 agents 目录），再升级并重启。现有连接会中断。',
    'setup.summary.pair': '版本已兼容，可直接配对，无需重装或重启。',
    'setup.create': '为 termexo 用户创建 /home/proj 项目目录',
    'setup.ready': 'termexo 用户可读写 /home/proj。',
    'setup.blocked': '/home/proj 被占用或不可用，原目录将保留。打开后请选择可写的项目目录。',
    'setup.pairNotice':
      '通过 SSH 核对 HTTPS 证书，将控制令牌保存到本机凭据库，随后打开远程工作台。默认不共享网络。',
    'setup.apply.install': '安装并打开',
    'setup.apply.upgrade': '备份、升级并打开',
    'setup.apply.pair': '配对并打开',
    'setup.verifying': '正在核对证书和访问权限…',
    'setup.transferring': '正在下载、校验和部署 Termexo Server，请保持桌面端开启。',
    'setup.applying': '正在配置…',
    'setup.retry': '重新检查',
    'setup.done': '服务器已配对',
    'setup.error.address': '请输入局域网私有 IPv4 地址和 1 到 65535 之间的 SSH 端口。',
    'setup.error.connect': 'SSH 连接失败或中断。请检查地址、端口和设备状态后重试。',
    'setup.error.auth': 'SSH 登录失败，请核对 root 密码并确认设备允许密码登录。',
    'setup.error.changed':
      'SSH 主机密钥已变更或无法核对，请先在路由器核实，再检查本机 known_hosts。',
    'setup.error.platform': '请使用带 procd 的 ARM64 或 x64 OpenWrt / iStoreOS 设备和 root 账号。',
    'setup.error.layout':
      '现有安装不完整或使用了自定义配置。请检查 /opt/termexo、服务账号、procd 和局域网绑定，不会自动覆盖。',
    'setup.error.tools':
      '路由器缺少工具。请检查 su、openssl、stat、sha256sum 和 mktemp。新安装还需要 useradd、groupadd、userdel 和 groupdel。',
    'setup.error.directory': '无法安全创建 /home/proj。请检查权限，或取消勾选创建目录。',
    'setup.error.stopped': '请先在路由器启动现有 Termexo 服务，再重试。',
    'setup.error.stale': 'SSH 会话已过期或主机信息已变化，请重新检查设备。',
    'setup.error.busy': '请先结束服务器上正在运行的终端和 Agent，再重新检查。',
    'setup.error.space': '安装分区至少需要 75 MiB 可用空间，请清理后重试。',
    'setup.error.locked': '已有配置任务在进行，请稍后重试。',
    'setup.error.download': '本机无法下载安装包，请检查 GitHub 连接后重试。',
    'setup.error.hash': '安装包校验失败，已拒绝安装。',
    'setup.error.account': '无法创建服务账号，请检查设备上的账号管理工具。',
    'setup.error.backup': '备份失败，请检查磁盘空间和服务数据。',
    'setup.error.start': '服务启动失败，请检查 procd 和 7420 端口。',
    'setup.error.stop': '无法停止服务，请检查设备状态。',
    'setup.error.cert': '证书缺失或指纹不一致，请在设备上核对 HTTPS 证书。已保存的指纹不会被覆盖。',
    'setup.error.token': '无法读取服务账号的控制令牌。',
    'setup.error.rollback': '自动恢复失败，请检查 /opt/termexo 下的备份，再重启服务。',
    'setup.error.restored': '配置失败，已恢复原程序并重新提交启动命令。',
    'setup.error.timeout': '配置超时，请确认远端服务和备份状态后重新连接。',
    'setup.error.verify':
      '远端配置已执行，但配对失败。请检查 HTTPS 端口 7420 是否可达，再重新配对。',
    'setup.error.save': '远端已验证，本机保存失败。请检查本机凭据库再重新配对。',
    'setup.error.version': '无法确认版本，请检查现有服务程序。',
    'setup.error.conflict': '此地址已有重复或只读记录，请先检查远程主机列表。',
    'setup.error.open': '请先关闭此主机的远程工作台，并等待 Agent 传输结束。',
    'setup.error.desktop': '请在桌面端主窗口使用 SSH 配置。',
    'setup.error.script': '无法确认配置结果，请检查远端服务和备份状态后重试。',
  },
  es: {
    'setup.title': 'Configurar Termexo Server por SSH',
    'setup.subtitle': 'iStoreOS / OpenWrt · ARM64 o x64 · Puerto HTTPS 7420',
    'setup.host': 'Host SSH',
    'setup.identity': 'Identidad y comprobaciones',
    'setup.review': 'Confirmar configuración',
    'setup.edit': 'Cambiar host',
    'setup.ip': 'Dirección IPv4 LAN del router',
    'setup.port': 'Puerto SSH',
    'setup.scope':
      'Usa la cuenta root del router. Comprobaremos su clave SSH antes de pedir una contraseña.',
    'setup.identify': 'Comprobar clave del host',
    'setup.connecting': 'Conectando…',
    'setup.known': 'La clave SSH coincide con el archivo known_hosts de este equipo',
    'setup.unknown': 'Clave SSH nueva. Compara esta huella en el router antes de continuar.',
    'setup.confirm': 'He verificado esta huella y confío en esta conexión.',
    'setup.password': 'Contraseña SSH de root',
    'setup.readOnly':
      'La contraseña se usa una sola vez y nunca se guarda. El siguiente paso solo inspecciona el dispositivo.',
    'setup.inspect': 'Comprobar dispositivo',
    'setup.inspecting': 'Comprobando dispositivo…',
    'setup.absent': 'No instalado',
    'setup.summary.install':
      'Instalar en /opt/termexo, crear la cuenta de servicio termexo y habilitar el inicio automático en esta dirección LAN.',
    'setup.summary.upgrade':
      'Hacer copia de seguridad del programa, la configuración y los datos del servicio (sin agents), luego actualizar y reiniciar. Se interrumpirán las conexiones.',
    'setup.summary.pair': 'Ya compatible. Emparejar sin reinstalar ni reiniciar.',
    'setup.create': 'Crear /home/proj para el usuario termexo',
    'setup.ready': 'El usuario termexo puede escribir en /home/proj.',
    'setup.blocked':
      '/home/proj está en uso o no disponible. No se modificará. Elige un directorio de proyecto con permisos de escritura al abrir.',
    'setup.pairNotice':
      'Verifica el certificado HTTPS por SSH, guarda el token de control en el almacén de credenciales de este equipo y abre el espacio de trabajo. El uso compartido de red permanece desactivado.',
    'setup.apply.install': 'Instalar y abrir',
    'setup.apply.upgrade': 'Respaldar, actualizar y abrir',
    'setup.apply.pair': 'Emparejar y abrir',
    'setup.verifying': 'Verificando el certificado y el acceso…',
    'setup.transferring':
      'Descargando, verificando y desplegando Termexo Server. Mantén abierta la aplicación de escritorio.',
    'setup.applying': 'Configurando…',
    'setup.retry': 'Volver a comprobar',
    'setup.done': 'Servidor emparejado',
    'setup.error.address':
      'Introduce una dirección IPv4 LAN privada y un puerto SSH entre 1 y 65535.',
    'setup.error.connect':
      'La conexión SSH falló o se perdió. Comprueba la dirección, el puerto y el estado del dispositivo antes de reintentar.',
    'setup.error.auth':
      'Error de inicio de sesión SSH. Comprueba la contraseña de root y que el acceso por contraseña esté habilitado.',
    'setup.error.changed':
      'La clave SSH cambió o no se pudo comprobar. Verifícala en el router antes de actualizar known_hosts.',
    'setup.error.platform':
      'Usa root en un dispositivo OpenWrt / iStoreOS ARM64 o x64 con procd.',
    'setup.error.layout':
      'Instalación personalizada o incompleta. Comprueba /opt/termexo, la cuenta de servicio, procd y la dirección LAN. No se reemplazará automáticamente.',
    'setup.error.tools':
      'Faltan herramientas en el router. Comprueba su, openssl, stat, sha256sum y mktemp. Las instalaciones nuevas también requieren useradd, groupadd, userdel y groupdel.',
    'setup.error.directory':
      'No se pudo crear /home/proj de forma segura. Comprueba los permisos u omite la creación del directorio.',
    'setup.error.stopped': 'Inicia el servicio Termexo existente en el router y vuelve a intentarlo.',
    'setup.error.stale': 'La sesión SSH expiró o el host cambió. Vuelve a comprobar el dispositivo.',
    'setup.error.busy': 'Detén los terminales y Agents activos en el servidor antes de actualizar.',
    'setup.error.space':
      'Libera al menos 75 MiB en el volumen de instalación antes de continuar.',
    'setup.error.locked': 'Hay otra configuración en curso. Espera a que termine y reintenta.',
    'setup.error.download':
      'El escritorio no pudo descargar la versión. Comprueba el acceso a GitHub y reintenta.',
    'setup.error.hash': 'Falló la verificación del paquete. Se rechazó el paquete.',
    'setup.error.account':
      'No se pudo crear la cuenta de servicio. Comprueba las herramientas de cuentas en el router.',
    'setup.error.backup':
      'Falló la copia de seguridad. Comprueba el espacio en disco y los datos del servicio antes de reintentar.',
    'setup.error.start': 'El servicio no pudo iniciarse. Comprueba procd y el puerto 7420.',
    'setup.error.stop': 'No se pudo detener el servicio. Comprueba el router antes de reintentar.',
    'setup.error.cert':
      'Certificado faltante o huella distinta. Verifica la huella HTTPS en el dispositivo. No se reemplazó la huella guardada.',
    'setup.error.token': 'No se pudo leer el token de control de la cuenta de servicio.',
    'setup.error.rollback':
      'Falló la recuperación. Comprueba la copia de seguridad en /opt/termexo antes de reiniciar el servicio.',
    'setup.error.restored':
      'La configuración falló. Se restauró el binario anterior y se inició el servicio.',
    'setup.error.timeout':
      'Se agotó el tiempo de configuración. Comprueba el servicio y la copia de seguridad antes de reconectar.',
    'setup.error.verify':
      'El despliegue finalizó, pero el emparejamiento falló. Comprueba que el puerto HTTPS 7420 sea accesible y vuelve a emparejar.',
    'setup.error.save':
      'El emparejamiento tuvo éxito pero no se pudieron guardar las credenciales locales. Comprueba el almacén de credenciales.',
    'setup.error.version':
      'No se pudo verificar la versión instalada. Comprueba el binario existente.',
    'setup.error.conflict':
      'Esta dirección tiene entradas duplicadas o de solo lectura. Resuélvelas antes de emparejar.',
    'setup.error.open':
      'Cierra el espacio de trabajo de este host y espera a que terminen las transferencias de Agent antes de continuar.',
    'setup.error.desktop': 'La configuración SSH solo está disponible en la ventana principal de escritorio.',
    'setup.error.script':
      'No se pudo confirmar la configuración. Comprueba el servicio remoto y las copias de seguridad antes de reintentar.',
  },
  fr: {
    'setup.title': 'Configurer Termexo Server via SSH',
    'setup.subtitle': 'iStoreOS / OpenWrt · ARM64 ou x64 · Port HTTPS 7420',
    'setup.host': 'Hôte SSH',
    'setup.identity': 'Identité et vérifications',
    'setup.review': 'Confirmer la configuration',
    'setup.edit': 'Changer d’hôte',
    'setup.ip': 'Adresse IPv4 LAN du routeur',
    'setup.port': 'Port SSH',
    'setup.scope':
      'Utilisez le compte root du routeur. Nous vérifierons sa clé SSH avant de demander un mot de passe.',
    'setup.identify': 'Vérifier la clé de l’hôte',
    'setup.connecting': 'Connexion…',
    'setup.known': 'La clé SSH correspond au fichier known_hosts de cet ordinateur',
    'setup.unknown': 'Nouvelle clé SSH. Comparez cette empreinte sur le routeur avant de continuer.',
    'setup.confirm': 'J’ai vérifié cette empreinte et je fais confiance à cette connexion.',
    'setup.password': 'Mot de passe SSH de root',
    'setup.readOnly':
      'Le mot de passe est utilisé une seule fois et jamais enregistré. L’étape suivante ne fait que vérifier l’appareil.',
    'setup.inspect': 'Vérifier l’appareil',
    'setup.inspecting': 'Vérification de l’appareil…',
    'setup.absent': 'Non installé',
    'setup.summary.install':
      'Installer dans /opt/termexo, créer le compte de service termexo et activer le démarrage automatique sur cette adresse LAN.',
    'setup.summary.upgrade':
      'Sauvegarder le programme, la configuration et les données du service (hors agents), puis mettre à jour et redémarrer. Les connexions seront interrompues.',
    'setup.summary.pair': 'Déjà compatible. Associer sans réinstaller ni redémarrer.',
    'setup.create': 'Créer /home/proj pour l’utilisateur termexo',
    'setup.ready': 'L’utilisateur termexo peut écrire dans /home/proj.',
    'setup.blocked':
      '/home/proj est utilisé ou indisponible. Il restera inchangé. Choisissez un dossier de projet accessible en écriture après l’ouverture.',
    'setup.pairNotice':
      'Vérifie le certificat HTTPS via SSH, enregistre le jeton de contrôle dans le trousseau local et ouvre l’espace de travail. Le partage réseau reste désactivé.',
    'setup.apply.install': 'Installer et ouvrir',
    'setup.apply.upgrade': 'Sauvegarder, mettre à jour et ouvrir',
    'setup.apply.pair': 'Associer et ouvrir',
    'setup.verifying': 'Vérification du certificat et de l’accès…',
    'setup.transferring':
      'Téléchargement, vérification et déploiement de Termexo Server. Gardez l’application de bureau ouverte.',
    'setup.applying': 'Configuration…',
    'setup.retry': 'Vérifier à nouveau',
    'setup.done': 'Serveur associé',
    'setup.error.address':
      'Saisissez une adresse IPv4 LAN privée et un port SSH compris entre 1 et 65535.',
    'setup.error.connect':
      'La connexion SSH a échoué ou a été perdue. Vérifiez l’adresse, le port et l’état de l’appareil avant de réessayer.',
    'setup.error.auth':
      'Échec de la connexion SSH. Vérifiez le mot de passe root et que l’authentification par mot de passe est activée.',
    'setup.error.changed':
      'La clé SSH a changé ou n’a pas pu être vérifiée. Vérifiez-la sur le routeur avant de mettre à jour known_hosts.',
    'setup.error.platform':
      'Utilisez root sur un appareil OpenWrt / iStoreOS ARM64 ou x64 avec procd.',
    'setup.error.layout':
      'Installation personnalisée ou incomplète. Vérifiez /opt/termexo, le compte de service, procd et l’adresse LAN. Aucun remplacement automatique.',
    'setup.error.tools':
      'Outils manquants sur le routeur. Vérifiez su, openssl, stat, sha256sum et mktemp. Une nouvelle installation nécessite aussi useradd, groupadd, userdel et groupdel.',
    'setup.error.directory':
      'Impossible de créer /home/proj en toute sécurité. Vérifiez les permissions ou ignorez la création du dossier.',
    'setup.error.stopped': 'Démarrez le service Termexo existant sur le routeur puis réessayez.',
    'setup.error.stale': 'La session SSH a expiré ou l’hôte a changé. Vérifiez à nouveau l’appareil.',
    'setup.error.busy': 'Arrêtez les terminaux et Agents actifs sur le serveur avant de mettre à jour.',
    'setup.error.space':
      'Libérez au moins 75 Mio sur le volume d’installation avant de continuer.',
    'setup.error.locked': 'Une autre configuration est en cours. Attendez qu’elle se termine puis réessayez.',
    'setup.error.download':
      'Impossible de télécharger le paquet. Vérifiez l’accès à GitHub et réessayez.',
    'setup.error.hash': 'Échec de la vérification du paquet. Le paquet a été rejeté.',
    'setup.error.account':
      'Impossible de créer le compte de service. Vérifiez les outils de gestion de comptes sur le routeur.',
    'setup.error.backup':
      'Échec de la sauvegarde. Vérifiez l’espace disque et les données du service avant de réessayer.',
    'setup.error.start': 'Le service n’a pas pu démarrer. Vérifiez procd et le port 7420.',
    'setup.error.stop': 'Impossible d’arrêter le service. Vérifiez le routeur avant de réessayer.',
    'setup.error.cert':
      'Certificat manquant ou empreinte différente. Vérifiez l’empreinte HTTPS sur l’appareil. L’empreinte enregistrée n’a pas été remplacée.',
    'setup.error.token': 'Impossible de lire le jeton de contrôle du compte de service.',
    'setup.error.rollback':
      'Échec de la restauration. Vérifiez la sauvegarde dans /opt/termexo avant de redémarrer le service.',
    'setup.error.restored':
      'La configuration a échoué. L’ancien binaire a été restauré et le service a redémarré.',
    'setup.error.timeout':
      'Délai de configuration dépassé. Vérifiez le service et la sauvegarde avant de vous reconnecter.',
    'setup.error.verify':
      'Déploiement terminé, mais l’association a échoué. Vérifiez que le port HTTPS 7420 est joignable puis réessayez.',
    'setup.error.save':
      'Association réussie, mais impossible d’enregistrer les identifiants locaux. Vérifiez le trousseau de cet ordinateur.',
    'setup.error.version':
      'Impossible de vérifier la version installée. Vérifiez le binaire existant.',
    'setup.error.conflict':
      'Cette adresse possède des entrées en double ou en lecture seule. Résolvez-les avant d’associer.',
    'setup.error.open':
      'Fermez l’espace de travail de cet hôte et attendez la fin des transferts Agent avant de continuer.',
    'setup.error.desktop': 'La configuration SSH est disponible uniquement dans la fenêtre principale du bureau.',
    'setup.error.script':
      'Impossible de confirmer la configuration. Vérifiez le service distant et les sauvegardes avant de réessayer.',
  },
  de: {
    'setup.title': 'Termexo Server per SSH einrichten',
    'setup.subtitle': 'iStoreOS / OpenWrt · ARM64 oder x64 · HTTPS-Port 7420',
    'setup.host': 'SSH-Host',
    'setup.identity': 'Identität und Prüfungen',
    'setup.review': 'Einrichtung bestätigen',
    'setup.edit': 'Host ändern',
    'setup.ip': 'LAN-IPv4-Adresse des Routers',
    'setup.port': 'SSH-Port',
    'setup.scope':
      'Verwende das root-Konto des Routers. Der SSH-Schlüssel wird geprüft, bevor ein Passwort abgefragt wird.',
    'setup.identify': 'Host-Schlüssel prüfen',
    'setup.connecting': 'Verbinden…',
    'setup.known': 'SSH-Schlüssel stimmt mit known_hosts dieses Computers überein',
    'setup.unknown': 'Neuer SSH-Schlüssel. Vergleiche diesen Fingerabdruck vor dem Fortfahren auf dem Router.',
    'setup.confirm': 'Ich habe diesen Fingerabdruck geprüft und vertraue dieser Verbindung.',
    'setup.password': 'SSH-Passwort für root',
    'setup.readOnly':
      'Das Passwort wird einmalig verwendet und nie gespeichert. Der nächste Schritt prüft das Gerät nur lesend.',
    'setup.inspect': 'Gerät prüfen',
    'setup.inspecting': 'Gerät wird geprüft…',
    'setup.absent': 'Nicht installiert',
    'setup.summary.install':
      'In /opt/termexo installieren, das Dienstkonto termexo erstellen und den Autostart auf dieser LAN-Adresse aktivieren.',
    'setup.summary.upgrade':
      'Programm, Konfiguration und Dienstdaten (ohne agents) sichern, dann aktualisieren und neu starten. Verbindungen werden unterbrochen.',
    'setup.summary.pair': 'Bereits kompatibel. Ohne Neuinstallation oder Neustart koppeln.',
    'setup.create': '/home/proj für den Benutzer termexo erstellen',
    'setup.ready': 'Der Benutzer termexo kann in /home/proj schreiben.',
    'setup.blocked':
      '/home/proj ist belegt oder nicht verfügbar und bleibt unverändert. Wähle nach dem Öffnen ein beschreibbares Projektverzeichnis.',
    'setup.pairNotice':
      'HTTPS-Zertifikat per SSH prüfen, Steuerungstoken im lokalen Anmeldeinformationsspeicher sichern und die Workbench öffnen. Netzwerkfreigabe bleibt aus.',
    'setup.apply.install': 'Installieren und öffnen',
    'setup.apply.upgrade': 'Sichern, aktualisieren und öffnen',
    'setup.apply.pair': 'Koppeln und öffnen',
    'setup.verifying': 'Zertifikat und Zugriff werden geprüft…',
    'setup.transferring':
      'Termexo Server wird heruntergeladen, geprüft und bereitgestellt. Lass die Desktop-App geöffnet.',
    'setup.applying': 'Wird eingerichtet…',
    'setup.retry': 'Erneut prüfen',
    'setup.done': 'Server gekoppelt',
    'setup.error.address':
      'Gib eine private LAN-IPv4-Adresse und einen SSH-Port zwischen 1 und 65535 ein.',
    'setup.error.connect':
      'SSH-Verbindung fehlgeschlagen oder unterbrochen. Prüfe Adresse, Port und Gerätestatus vor einem neuen Versuch.',
    'setup.error.auth':
      'SSH-Anmeldung fehlgeschlagen. Prüfe das root-Passwort und ob Passwortanmeldung aktiviert ist.',
    'setup.error.changed':
      'Der SSH-Schlüssel hat sich geändert oder konnte nicht geprüft werden. Prüfe ihn auf dem Router, bevor du known_hosts aktualisierst.',
    'setup.error.platform':
      'Verwende root auf einem ARM64- oder x64-OpenWrt-/iStoreOS-Gerät mit procd.',
    'setup.error.layout':
      'Benutzerdefinierte oder unvollständige Installation. Prüfe /opt/termexo, Dienstkonto, procd und LAN-Bindung. Kein automatisches Überschreiben.',
    'setup.error.tools':
      'Fehlende Router-Werkzeuge. Prüfe su, openssl, stat, sha256sum und mktemp. Neuinstallationen benötigen zudem useradd, groupadd, userdel und groupdel.',
    'setup.error.directory':
      '/home/proj konnte nicht sicher erstellt werden. Prüfe die Rechte oder überspringe die Verzeichniserstellung.',
    'setup.error.stopped': 'Starte den vorhandenen Termexo-Dienst auf dem Router und versuche es erneut.',
    'setup.error.stale': 'Die SSH-Sitzung ist abgelaufen oder der Host hat sich geändert. Prüfe das Gerät erneut.',
    'setup.error.busy': 'Beende aktive Terminals und Agents auf dem Server, bevor du aktualisierst.',
    'setup.error.space':
      'Gib vor dem Fortfahren mindestens 75 MiB auf dem Installationsvolume frei.',
    'setup.error.locked': 'Eine andere Einrichtung läuft bereits. Warte auf deren Abschluss und versuche es erneut.',
    'setup.error.download':
      'Das Paket konnte nicht heruntergeladen werden. Prüfe den Zugang zu GitHub und versuche es erneut.',
    'setup.error.hash': 'Paketprüfung fehlgeschlagen. Das Paket wurde abgelehnt.',
    'setup.error.account':
      'Dienstkonto konnte nicht erstellt werden. Prüfe die Kontowerkzeuge auf dem Router.',
    'setup.error.backup':
      'Sicherung fehlgeschlagen. Prüfe Speicherplatz und Dienstdaten vor einem neuen Versuch.',
    'setup.error.start': 'Der Dienst konnte nicht gestartet werden. Prüfe procd und Port 7420.',
    'setup.error.stop': 'Der Dienst konnte nicht gestoppt werden. Prüfe den Router vor einem neuen Versuch.',
    'setup.error.cert':
      'Zertifikat fehlt oder Fingerabdruck stimmt nicht überein. Prüfe den HTTPS-Fingerabdruck auf dem Gerät. Der gespeicherte Pin wurde nicht ersetzt.',
    'setup.error.token': 'Das Steuerungstoken des Dienstkontos konnte nicht gelesen werden.',
    'setup.error.rollback':
      'Wiederherstellung fehlgeschlagen. Prüfe das Backup unter /opt/termexo vor dem Neustart des Dienstes.',
    'setup.error.restored':
      'Einrichtung fehlgeschlagen. Die vorherige Programmdatei wurde wiederhergestellt und der Dienst gestartet.',
    'setup.error.timeout':
      'Zeitüberschreitung bei der Einrichtung. Prüfe Dienst und Backup vor einer erneuten Verbindung.',
    'setup.error.verify':
      'Bereitstellung abgeschlossen, aber Kopplung fehlgeschlagen. Prüfe, ob HTTPS-Port 7420 erreichbar ist, und kopple erneut.',
    'setup.error.save':
      'Kopplung erfolgreich, aber lokale Zugangsdaten konnten nicht gespeichert werden. Prüfe den lokalen Speicher.',
    'setup.error.version':
      'Die installierte Version konnte nicht geprüft werden. Überprüfe die vorhandene Programmdatei.',
    'setup.error.conflict':
      'Für diese Adresse gibt es doppelte oder schreibgeschützte Einträge. Behebe sie vor dem Koppeln.',
    'setup.error.open':
      'Schließe die Workbench dieses Hosts und warte auf laufende Agent-Übertragungen, bevor du fortfährst.',
    'setup.error.desktop': 'SSH-Einrichtung ist nur im Desktop-Hauptfenster verfügbar.',
    'setup.error.script':
      'Einrichtung konnte nicht bestätigt werden. Prüfe den Dienst und eventuelle Backups vor einem neuen Versuch.',
  },
  ja: {
    'setup.title': 'SSH で Termexo Server をセットアップ',
    'setup.subtitle': 'iStoreOS / OpenWrt · ARM64 または x64 · HTTPS ポート 7420',
    'setup.host': 'SSH ホスト',
    'setup.identity': 'ホスト確認と検査',
    'setup.review': '設定の確認',
    'setup.edit': 'ホストを変更',
    'setup.ip': 'ルーターの LAN IPv4 アドレス',
    'setup.port': 'SSH ポート',
    'setup.scope':
      'ルーターの root アカウントを使用します。パスワード入力前に SSH ホスト鍵を確認します。',
    'setup.identify': 'ホスト鍵を確認',
    'setup.connecting': '接続中…',
    'setup.known': 'SSH 鍵はこの PC の known_hosts と一致しました',
    'setup.unknown': '新しい SSH 鍵です。続行前にルーター側でフィンガープリントを確認してください。',
    'setup.confirm': 'フィンガープリントを確認し、この接続を信頼します。',
    'setup.password': 'root の SSH パスワード',
    'setup.readOnly':
      'パスワードは今回のみ使用され保存されません。次の手順では端末状態の確認のみ行います。',
    'setup.inspect': 'デバイスを検査',
    'setup.inspecting': 'デバイスを検査中…',
    'setup.absent': '未インストール',
    'setup.summary.install':
      '/opt/termexo にインストールし、termexo サービスアカウントを作成してこの LAN アドレスで自動起動を有効にします。',
    'setup.summary.upgrade':
      'プログラム・設定・サービスデータ（agents を除く）をバックアップしてから更新・再起動します。既存接続は切断されます。',
    'setup.summary.pair': 'すでに互換バージョンです。再インストールや再起動なしでペアリングします。',
    'setup.create': 'termexo ユーザー用に /home/proj を作成する',
    'setup.ready': 'termexo ユーザーは /home/proj に書き込み可能です。',
    'setup.blocked':
      '/home/proj は使用中または利用不可のため変更しません。接続後に書き込み可能なディレクトリを選んでください。',
    'setup.pairNotice':
      'SSH 経由で HTTPS 証明書を検証し、制御トークンを本機の資格情報ストアに保存してワークベンチを開きます。ネットワーク共有はオフのままです。',
    'setup.apply.install': 'インストールして開く',
    'setup.apply.upgrade': 'バックアップ・更新して開く',
    'setup.apply.pair': 'ペアリングして開く',
    'setup.verifying': '証明書とアクセス権限を確認中…',
    'setup.transferring':
      'Termexo Server をダウンロード・検証・配置しています。デスクトップアプリを開いたままにしてください。',
    'setup.applying': 'セットアップ中…',
    'setup.retry': '再確認',
    'setup.done': 'サーバーをペアリングしました',
    'setup.error.address': 'プライベート LAN IPv4 アドレスと 1〜65535 の SSH ポートを入力してください。',
    'setup.error.connect':
      'SSH 接続に失敗または切断されました。アドレス、ポート、デバイス状態を確認して再試行してください。',
    'setup.error.auth':
      'SSH ログインに失敗しました。root パスワードとパスワード認証が有効か確認してください。',
    'setup.error.changed':
      'SSH ホスト鍵が変更されたか確認できませんでした。known_hosts 更新前にルーターで確認してください。',
    'setup.error.platform':
      'procd を備えた ARM64 または x64 の OpenWrt / iStoreOS デバイスで root を使用してください。',
    'setup.error.layout':
      '独自設定または不完全なインストールです。/opt/termexo・サービスアカウント・procd・LAN バインドを確認してください。自動上書きは行いません。',
    'setup.error.tools':
      'ルーターに必要なツールが不足しています。su・openssl・stat・sha256sum・mktemp（新規では useradd・groupadd・userdel・groupdel も必要）を確認してください。',
    'setup.error.directory':
      '/home/proj を安全に作成できませんでした。権限を確認するか作成をスキップしてください。',
    'setup.error.stopped': 'ルーター上の既存 Termexo サービスを起動してから再試行してください。',
    'setup.error.stale': 'SSH セッションが期限切れかホスト状態が変化しました。再度検査してください。',
    'setup.error.busy': '更新前にサーバー上のアクティブなターミナルと Agent を終了してください。',
    'setup.error.space': 'インストール先ボリュームに 75 MiB 以上の空き容量を確保してください。',
    'setup.error.locked': '別のセットアップが実行中です。完了を待ってから再試行してください。',
    'setup.error.download':
      'パッケージをダウンロードできませんでした。GitHub への接続を確認して再試行してください。',
    'setup.error.hash': 'パッケージ検証に失敗したため中止しました。',
    'setup.error.account':
      'サービスアカウントを作成できませんでした。ルーターのアカウント管理ツールを確認してください。',
    'setup.error.backup':
      'バックアップに失敗しました。空き容量とサービスデータを確認して再試行してください。',
    'setup.error.start': 'サービスを起動できませんでした。procd とポート 7420 を確認してください。',
    'setup.error.stop': 'サービスを停止できませんでした。ルーターの状態を確認して再試行してください。',
    'setup.error.cert':
      '証明書が見つからないかフィンガープリントが一致しません。デバイスの HTTPS 証明書を確認してください。保存済みピンは上書きされていません。',
    'setup.error.token': 'サービスアカウントの制御トークンを読み取れませんでした。',
    'setup.error.rollback':
      '復旧に失敗しました。サービス再起動前に /opt/termexo のバックアップを確認してください。',
    'setup.error.restored':
      'セットアップに失敗しました。以前のバイナリを復元しサービスを再起動しました。',
    'setup.error.timeout':
      'セットアップがタイムアウトしました。再接続前にサービスとバックアップを確認してください。',
    'setup.error.verify':
      '配置は完了しましたがペアリングに失敗しました。HTTPS ポート 7420 への到達性を確認して再ペアリングしてください。',
    'setup.error.save':
      'ペアリングは成功しましたがローカル資格情報を保存できませんでした。資格情報ストアを確認してください。',
    'setup.error.version': 'インストール済みバージョンを確認できませんでした。既存バイナリを確認してください。',
    'setup.error.conflict':
      'このアドレスには重複または読み取り専用の項目があります。解消してからペアリングしてください。',
    'setup.error.open':
      'このホストのワークベンチを閉じ、Agent 転送が終わってから続行してください。',
    'setup.error.desktop': 'SSH セットアップはデスクトップのメインウィンドウでのみ利用できます。',
    'setup.error.script':
      'セットアップ結果を確認できませんでした。リモートサービスとバックアップを確認して再試行してください。',
  },
  ko: {
    'setup.title': 'SSH로 Termexo Server 설정',
    'setup.subtitle': 'iStoreOS / OpenWrt · ARM64 또는 x64 · HTTPS 포트 7420',
    'setup.host': 'SSH 호스트',
    'setup.identity': '신원 확인 및 점검',
    'setup.review': '설정 확인',
    'setup.edit': '호스트 변경',
    'setup.ip': '라우터 LAN IPv4 주소',
    'setup.port': 'SSH 포트',
    'setup.scope':
      '라우터의 root 계정을 사용합니다. 비밀번호를 입력하기 전에 SSH 호스트 키를 먼저 확인합니다.',
    'setup.identify': '호스트 키 확인',
    'setup.connecting': '연결 중…',
    'setup.known': 'SSH 키가 이 컴퓨터의 known_hosts와 일치합니다',
    'setup.unknown': '새 SSH 키입니다. 계속하기 전에 라우터에서 지문을 대조하세요.',
    'setup.confirm': '이 지문을 확인했으며 이 연결을 신뢰합니다.',
    'setup.password': 'root SSH 비밀번호',
    'setup.readOnly':
      '비밀번호는 한 번만 사용되며 저장되지 않습니다. 다음 단계에서는 장치 상태만 점검합니다.',
    'setup.inspect': '장치 점검',
    'setup.inspecting': '장치 점검 중…',
    'setup.absent': '설치되지 않음',
    'setup.summary.install':
      '/opt/termexo에 설치하고 termexo 서비스 계정을 생성한 뒤 이 LAN 주소에서 자동 시작을 활성화합니다.',
    'setup.summary.upgrade':
      '프로그램, 설정 및 서비스 데이터(agents 제외)를 백업한 뒤 업그레이드하고 재시작합니다. 기존 연결이 끊어집니다.',
    'setup.summary.pair': '이미 호환되는 버전입니다. 재설치나 재시작 없이 페어링합니다.',
    'setup.create': 'termexo 사용자를 위해 /home/proj 생성',
    'setup.ready': 'termexo 사용자가 /home/proj에 쓸 수 있습니다.',
    'setup.blocked':
      '/home/proj가 사용 중이거나 사용할 수 없어 그대로 둡니다. 연 후 쓰기 가능한 프로젝트 디렉터리를 선택하세요.',
    'setup.pairNotice':
      'SSH로 HTTPS 인증서를 검증하고 제어 토큰을 이 컴퓨터의 자격 증명 저장소에 저장한 뒤 워크벤치를 엽니다. 네트워크 공유는 꺼진 상태로 유지됩니다.',
    'setup.apply.install': '설치 후 열기',
    'setup.apply.upgrade': '백업, 업그레이드 후 열기',
    'setup.apply.pair': '페어링 후 열기',
    'setup.verifying': '인증서와 접근 권한 확인 중…',
    'setup.transferring':
      'Termexo Server를 다운로드, 검증 및 배포하는 중입니다. 데스크톱 앱을 열어 두세요.',
    'setup.applying': '설정 중…',
    'setup.retry': '다시 확인',
    'setup.done': '서버 페어링 완료',
    'setup.error.address': '사설 LAN IPv4 주소와 1~65535 범위의 SSH 포트를 입력하세요.',
    'setup.error.connect':
      'SSH 연결에 실패했거나 끊어졌습니다. 주소, 포트 및 장치 상태를 확인한 뒤 다시 시도하세요.',
    'setup.error.auth':
      'SSH 로그인에 실패했습니다. root 비밀번호와 비밀번호 로그인 허용 여부를 확인하세요.',
    'setup.error.changed':
      'SSH 키가 변경되었거나 확인할 수 없습니다. known_hosts를 갱신하기 전에 라우터에서 확인하세요.',
    'setup.error.platform':
      'procd가 있는 ARM64 또는 x64 OpenWrt / iStoreOS 장치에서 root 계정을 사용하세요.',
    'setup.error.layout':
      '사용자 지정 또는 불완전한 설치입니다. /opt/termexo, 서비스 계정, procd, LAN 바인딩을 확인하세요. 자동으로 덮어쓰지 않습니다.',
    'setup.error.tools':
      '라우터에 필요한 도구가 없습니다. su, openssl, stat, sha256sum, mktemp를 확인하세요. 신규 설치에는 useradd, groupadd, userdel, groupdel도 필요합니다.',
    'setup.error.directory':
      '/home/proj를 안전하게 만들 수 없습니다. 권한을 확인하거나 디렉터리 생성을 건너뛰세요.',
    'setup.error.stopped': '라우터에서 기존 Termexo 서비스를 먼저 시작한 뒤 다시 시도하세요.',
    'setup.error.stale': 'SSH 세션이 만료되었거나 호스트 상태가 바뀌었습니다. 장치를 다시 점검하세요.',
    'setup.error.busy': '업그레이드 전에 서버에서 실행 중인 터미널과 Agent를 종료하세요.',
    'setup.error.space': '계속하기 전에 설치 볼륨에 최소 75 MiB의 여유 공간을 확보하세요.',
    'setup.error.locked': '다른 설정 작업이 진행 중입니다. 완료될 때까지 기다린 뒤 다시 시도하세요.',
    'setup.error.download':
      '릴리스 패키지를 다운로드하지 못했습니다. GitHub 연결을 확인한 뒤 다시 시도하세요.',
    'setup.error.hash': '패키지 검증에 실패하여 설치를 거부했습니다.',
    'setup.error.account':
      '서비스 계정을 만들지 못했습니다. 라우터의 계정 관리 도구를 확인하세요.',
    'setup.error.backup':
      '백업에 실패했습니다. 디스크 공간과 서비스 데이터를 확인한 뒤 다시 시도하세요.',
    'setup.error.start': '서비스를 시작하지 못했습니다. procd와 7420 포트를 확인하세요.',
    'setup.error.stop': '서비스를 중지하지 못했습니다. 라우터 상태를 확인한 뒤 다시 시도하세요.',
    'setup.error.cert':
      '인증서가 없거나 지문이 일치하지 않습니다. 장치에서 HTTPS 지문을 확인하세요. 저장된 핀은 덮어쓰지 않았습니다.',
    'setup.error.token': '서비스 계정의 제어 토큰을 읽지 못했습니다.',
    'setup.error.rollback':
      '복구에 실패했습니다. 서비스를 다시 시작하기 전에 /opt/termexo 아래의 백업을 확인하세요.',
    'setup.error.restored':
      '설정에 실패했습니다. 이전 바이너리를 복원하고 서비스를 다시 시작했습니다.',
    'setup.error.timeout':
      '설정 시간이 초과되었습니다. 다시 연결하기 전에 서비스와 백업 상태를 확인하세요.',
    'setup.error.verify':
      '배포는 완료되었지만 페어링에 실패했습니다. HTTPS 포트 7420에 접근할 수 있는지 확인하고 다시 페어링하세요.',
    'setup.error.save':
      '페어링은 성공했지만 로컬 자격 증명을 저장하지 못했습니다. 자격 증명 저장소를 확인하세요.',
    'setup.error.version': '설치된 버전을 확인할 수 없습니다. 기존 바이너리를 확인하세요.',
    'setup.error.conflict':
      '이 주소에 중복되었거나 읽기 전용인 항목이 있습니다. 먼저 정리한 뒤 페어링하세요.',
    'setup.error.open':
      '계속하기 전에 이 호스트의 워크벤치를 닫고 진행 중인 Agent 전송을 완료하세요.',
    'setup.error.desktop': 'SSH 설정은 데스크톱 기본 창에서만 사용할 수 있습니다.',
    'setup.error.script':
      '설정 결과를 확인할 수 없습니다. 원격 서비스와 백업 상태를 확인한 뒤 다시 시도하세요.',
  },
});
