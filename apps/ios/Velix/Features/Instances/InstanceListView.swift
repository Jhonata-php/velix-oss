import SwiftUI

/// Painéis Velix logados no app: trocar o ativo, adicionar outro (QR ou login)
/// e remover. Abre pelo "Trocar de painel" do menu Mais do próprio painel.
struct InstanceListView: View {
    @Environment(AppSession.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var isAddingInstance = false

    var body: some View {
        NavigationStack {
            List {
                ForEach(session.instanceStore.instances) { instance in
                    Button {
                        session.instanceStore.setActive(instance)
                        dismiss()
                    } label: {
                        HStack {
                            VStack(alignment: .leading) {
                                Text(instance.displayName)
                                Text(instance.userEmail)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            if instance.id == session.instanceStore.activeInstance?.id {
                                Image(systemName: "checkmark")
                                    .foregroundStyle(.tint)
                            }
                        }
                    }
                    .foregroundStyle(.primary)
                }
                .onDelete(perform: removeInstances)
            }
            .navigationTitle("Painéis")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Fechar") { dismiss() }
                }
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        isAddingInstance = true
                    } label: {
                        Label("Adicionar painel", systemImage: "plus")
                    }
                }
            }
            .sheet(isPresented: $isAddingInstance) {
                AddInstanceView(onFinished: { isAddingInstance = false })
            }
        }
    }

    private func removeInstances(at offsets: IndexSet) {
        // ponytail: não chama DELETE /push/devices/:id aqui — o id do device
        // token local ainda não é guardado em lugar nenhum (isso é do
        // PushManager, Task 10). Quando existir, buscar o id da instância
        // removida antes de `remove(_:)` e chamar o DELETE com o APIClient
        // dela.
        for index in offsets {
            session.instanceStore.remove(session.instanceStore.instances[index])
        }
    }
}

#Preview {
    InstanceListView()
        .environment(AppSession())
}
