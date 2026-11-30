export function validPort(port) {
  return Number.isInteger(port) && port >= 1 && port <= 65535
}

export class ProxyListener {
  constructor(createServer) {
    this.createServer = createServer
    this.servers = new Set()
    this.active = null
  }

  get port() {
    return this.active?.address()?.port
  }

  async change(port, persist = () => {}) {
    if (!validPort(port)) throw new Error('请输入 1 到 65535 之间的整数端口')
    if (this.changing) throw new Error('正在切换端口')
    if (this.port === port) return persist(port)
    this.changing = true
    const next = this.createServer()
    try {
      await new Promise((resolve, reject) => {
        next.once('error', reject)
        next.listen(port, '127.0.0.1', () => {
          next.removeListener('error', reject)
          resolve()
        })
      })
      persist(port)
      this.servers.add(next)
      next.once('close', () => this.servers.delete(next))
      const previous = this.active
      this.active = next
      previous?.close()
    } catch (error) {
      if (next.listening) next.close()
      throw error
    } finally {
      this.changing = false
    }
  }

  disconnect() {
    for (const server of this.servers) server.closeAllConnections()
  }

  stop() {
    this.active?.close()
    this.active = null
    this.disconnect()
  }
}
