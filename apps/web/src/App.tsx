function App() {
  return (
    <div className="min-h-screen">
      <header className="bg-white border-b border-gray-200 px-6 py-4">
        <div className="max-w-7xl mx-auto flex items-center justify-between">
          <h1 className="text-2xl font-bold text-gray-900">CampusOS</h1>
          <nav className="flex items-center gap-6 text-sm text-gray-600">
            <span>Dashboard</span>
            <span>Students</span>
            <span>Faculty</span>
            <span>Courses</span>
          </nav>
        </div>
      </header>
      <main className="max-w-7xl mx-auto px-6 py-8">
        <div className="text-center">
          <h2 className="text-3xl font-semibold text-gray-900 mb-4">CampusOS</h2>
          <p className="text-gray-600">College Management System - Foundation Initialized</p>
        </div>
      </main>
    </div>
  );
}

export default App;